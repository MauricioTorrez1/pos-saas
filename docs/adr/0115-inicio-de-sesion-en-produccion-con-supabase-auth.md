# ADR 0115: Inicio de sesión en producción con Supabase Auth, `tenant_id` puesto por un hook y controles propios donde el plan gratuito no llega

Estado: Aceptada (solo diseño; la implementación son las tareas AUTH-01 a AUTH-08) · Fecha: 2026-12-19 · **Reemplaza** la parte «Keycloak en la nube» del ADR 0006, la parte de Keycloak del ADR 0016, el proveedor del ADR 0039 (realm, clientes y mapeadores; se conservan la validación por JWKS, el filtro de tenant y el 401/403), el proveedor del ADR 0044 (se conservan la cookie sellada, la renovación en `proxy.ts` y el rol desde `GET /me`) y la consecuencia «Keycloak no tiene casa en producción todavía» del ADR 0081. Siguen sin cambio el PIN local (ADR 0006, 0029, 0043), la credencial de dispositivo (ADR 0054) y el portal de autofactura sin sesión (ADR 0091).

## Contexto
El núcleo ya corre en Cloud Run y la base en Supabase Free, a $0 al mes (ADR 0081). Nadie puede iniciar sesión en producción porque Keycloak, el proveedor de identidad (IdP, *identity provider*) de los ADR 0006 y 0039, no tiene dónde vivir gratis. Sin login no se despliegan el panel ni la facturación desde el panel; el portal de autofactura vive dentro del mismo panel y espera con él. La caja no depende de esto: vende sin internet con PIN local y sincroniza con su credencial de dispositivo.

El dueño pidió: «elige el gratis y que tenga buena calidad y seguridad al iniciar sesión».

Hoy hay pocos usuarios (la familia: dueño, encargado y cajeras), un negocio y un núcleo en una sola región. El plan es vender el sistema a más negocios, así que la decisión debe aguantar varios negocios sin cambiar de proveedor.

## Criterios
1. $0 al mes con el uso actual.
2. MFA (*multi-factor authentication*, segundo factor) con TOTP (código de una app autenticadora) o passkeys (llaves de acceso del dispositivo) para el dueño.
3. Política de contraseñas y revisión contra contraseñas filtradas.
4. Protección contra fuerza bruta (*brute force*, probar contraseñas sin parar).
5. Verificación de correo.
6. OIDC/JWT estándar que Spring valide con JWKS (las llaves públicas del emisor).
7. `tenant_id` y rol en el token, compatibles con RLS, que fija el negocio en cada transacción (ADR 0035).
8. Dependencia del proveedor (*lock-in*) y exportación de usuarios.
9. Recuperación de cuenta.
10. Duración de la sesión y rotación del token de renovación (*refresh token rotation*: cada uso entrega uno nuevo y el viejo deja de servir).
11. Qué cambia en el núcleo, el panel, el portal y la caja.
12. Cómo siguen funcionando el desarrollo local y CI.

## Lo que dice la documentación oficial (consultada el 2026-12-19)
| Criterio | Keycloak en Cloud Run | Supabase Auth (Free) | Clerk (Hobby) | Auth0 (Free) | Firebase con Identity Platform |
| --- | --- | --- | --- | --- | --- |
| Costo con el uso actual | $0 con mínimo 0 instancias, si cabe en el nivel gratuito junto al núcleo | $0; 50,000 MAU (usuarios activos al mes) incluidos | $0; 50,000 MRU | $0; 25,000 MAU | $0; 50,000 MAU |
| MFA TOTP | Sí (y WebAuthn) | **Sí** («Basic MFA» incluida) | **No** (solo Pro, 25 USD) | **No** (factores MFA desde Essentials) | Sí |
| Passkeys | Sí | Experimental | No en Hobby | Sí (passwordless) | No encontrado |
| Contraseñas filtradas | No viene integrado (requiere extensión) | **Solo Pro** | Sí | No en Free | No encontrado |
| Política de contraseñas | Sí | Sí (longitud mínima y tipos de carácter) | Sí | Sí | Sí (6 a 30 de mínimo, tipos de carácter) |
| Fuerza bruta | Bloqueo por cuenta integrado | Límites por IP (30 inicios de sesión cada 5 min, 15 verificaciones de MFA por minuto) y CAPTCHA (Turnstile o hCaptcha) | Sí | Sí | No encontrado |
| Verificación de correo | Sí, con SMTP propio | Sí, **requiere SMTP propio** (el integrado solo envía 2 correos por hora y solo al equipo del proyecto) | Sí | Sí | Sí |
| Token verificable por JWKS | Sí (RS256) | Sí: ES256 o RS256 en `/auth/v1/.well-known/jwks.json` | Sí | Sí | Sí |
| `tenant_id` en el token | Mapeador | **Custom Access Token Hook**, incluido en Free (función de PostgreSQL) | Plantillas de JWT | Actions | Claims de hasta 1,000 bytes, puestos con el Admin SDK |
| Sesión | Configurable | Token de acceso de 5 min a 1 h; renovación de un solo uso con detección de reúso; **tiempo máximo e inactividad solo en Pro** | Fija en 7 días | Configurable | Token de 1 h |
| Dónde viven los usuarios | Nuestra base | **Nuestra base** (`auth.users`, contraseñas en bcrypt) | Su nube | Su nube | Su nube |
| Operación | Imagen, actualizaciones, base propia, 1.25 a 2 GB de memoria | Nada nuevo: ya pagamos y operamos ese proyecto | Nada | Nada | Otro proveedor más |

Fuentes: `supabase.com/docs/guides/auth` (password-security, auth-mfa, auth-smtp, rate-limits, sessions, signing-keys, auth-hooks/custom-access-token-hook, auth-captcha, passkeys), `supabase.com/pricing`, `clerk.com/pricing`, `auth0.com/pricing`, `firebase.google.com/pricing`, `cloud.google.com/identity-platform/pricing`, `firebase.google.com/docs/auth/web/totp-mfa`, `firebase.google.com/docs/auth/admin/custom-claims`, `docs.cloud.google.com/identity-platform/docs/password-policy`, `keycloak.org/high-availability/multi-cluster/concepts-memory-and-cpu-sizing`, `keycloak.org/server/containers`, `keycloak.org/server/caching` y `cloud.google.com/run/pricing`.

## Opciones
1. **Keycloak en Cloud Run.** Es el más completo (TOTP, WebAuthn, bloqueo por cuenta, códigos de recuperación) y ya está probado en local. Keycloak recomienda 1,250 MB por instancia y un límite de 2 GB para producción chica. Con mínimo 0 instancias cabe en el nivel gratuito de Cloud Run (180,000 vCPU-s y 360,000 GiB-s al mes, compartidos con el núcleo), pero cada login después de un rato quieto espera el arranque de una JVM grande (decenas de segundos, aun con `kc.sh build`). Con una instancia siempre encendida, 2 GiB todo el mes suman unos 5.2 millones de GiB-s, y eso ya no es gratis. Además necesita su propia base dentro de los 500 MB de Supabase, actualizaciones de seguridad cada mes y monitoreo. Tampoco revisa contraseñas filtradas sin una extensión de terceros.
2. **Supabase Auth en el mismo proyecto.** Cuesta $0 y no agrega otro proveedor, otra cuenta ni otra pieza que operar. Los usuarios viven en nuestra propia base. Tiene TOTP, CAPTCHA, límites por IP, rotación de renovación y JWT asimétricos con JWKS, y el hook pone `tenant_id` con una función de PostgreSQL. En Free le faltan la revisión de contraseñas filtradas y los límites de duración de la sesión, y obliga a configurar un SMTP propio.
3. **IdP administrado en nivel gratuito.**
   - **Clerk** y **Auth0** no dan MFA en su plan gratuito. Es lo que más importa para la cuenta del dueño, y no se puede suplir con código propio.
   - **Firebase con Identity Platform** da TOTP gratis, pero no revisa contraseñas filtradas ni documenta protección contra fuerza bruta. Los claims se ponen desde el Admin SDK fuera del token, así que un cambio tarda en aplicar. Además suma otro proveedor y deja los usuarios fuera de nuestra base.

## Decisión
**Opción 2: Supabase Auth en el proyecto de Supabase que ya existe.**

La investigación no encontró un bloqueo: lo que le falta a Free se cubre con controles propios gratuitos (ver la tabla siguiente). Ninguna opción gratuita cumple todo. Supabase solo falla en dos criterios que podemos cubrir nosotros, mientras que Clerk y Auth0 fallan en MFA, que es justo lo que no podemos agregar. Si un día se paga Supabase Pro (ADR 0081, camino de crecimiento), los controles propios se apagan y se usan los integrados, sin cambiar de proveedor.

### Huecos de Free y cómo se cubren
| Hueco en Free | Control propio |
| --- | --- |
| Sin revisión de contraseñas filtradas | Cada contraseña nueva se fija desde el servidor del panel: alta por invitación, cambio y restablecimiento. Antes, el panel consulta la API de rangos de Pwned Passwords con anonimato k (*k-anonymity*: solo viajan los primeros 5 caracteres del SHA-1, nunca la contraseña) y rechaza la que aparezca. Es gratis y no lleva llave. El registro público está apagado, así que no hay otra forma de crear una contraseña. Un usuario con sesión que llame directo a la API de Supabase solo podría debilitar su propia cuenta, y el dueño tiene además MFA obligatorio. |
| Sin tiempo máximo ni inactividad de la sesión | La cookie sellada del panel (ADR 0044) guarda cuándo empezó y la última actividad. A las **12 horas** desde el login, o tras **1 hora** sin uso, el panel cierra la sesión y revoca el token de renovación con `signOut`. Es necesario porque en Free el token de renovación no vence solo. |
| El SMTP integrado no sirve para producción | SMTP propio con **Resend** (`smtp.resend.com`), la misma cuenta y el mismo dominio remitente del correo del corte (ADR 0052). Su plan gratuito da 100 correos al día. |
| Passkeys experimentales | El factor del dueño es TOTP. Las passkeys se agregan cuando Supabase las marque como estables, con un ADR corto. |

### Configuración (se declara con Terraform, proveedor `supabase/supabase`, junto con lo del ADR 0081)
- **Registro público apagado.** Las cuentas se crean por invitación: el dueño invita desde el panel y Supabase manda el correo de invitación, que verifica el correo. El primer dueño de cada negocio lo da de alta el alta de negocio (F0-15 en producción). Se exige correo confirmado.
- **Contraseñas** de al menos 12 caracteres, con minúsculas, mayúsculas y dígitos, más la revisión contra filtradas descrita arriba. Para cambiar la contraseña se pide autenticarse de nuevo.
- **MFA:** TOTP activado y **obligatorio para `owner`**. El núcleo rechaza con 403 `mfa_required` una petición de un dueño cuyo token no traiga `aal` = `aal2`. El panel lleva al alta del factor en el primer inicio de sesión. Para `manager` es opcional, y el dueño puede exigirlo después con un ajuste.
- **Fuerza bruta:** Cloudflare Turnstile (gratis) como CAPTCHA en inicio de sesión, invitación y restablecimiento. Los límites por IP de Supabase se quedan en sus valores por omisión. Como el login pasa por el servidor del panel, este manda la IP real del visitante en `Sb-Forwarded-For` con la llave secreta; si no, todos compartirían la IP del panel y el límite por IP no serviría. La verificación de TOTP ya tiene su límite fijo de 15 intentos por minuto.
- **Tokens:** firma asimétrica **ES256** (JWKS en `https://<ref>.supabase.co/auth/v1/.well-known/jwks.json`). El token de acceso dura **10 minutos**. La renovación es de un solo uso, con el intervalo de reúso por omisión (10 s): un token de renovación usado dos veces fuera de ese intervalo termina la sesión.
- **Redirecciones permitidas:** solo las URLs del panel en producción y `http://localhost:3000` en local.

### `tenant_id` en el token
- **Tabla puente** `auth_identity` (`auth_user_id` UUID de `auth.users`, `tenant_id`, `app_user_id`), creada por una migración de Flyway. Tiene `tenant_id` y RLS forzada como toda tabla de negocio, más una política de solo lectura **solo para el rol `supabase_auth_admin`**, que es el que ejecuta el hook. `pos_app` la lee con el negocio fijado, como siempre.
- **`public.custom_access_token_hook(event jsonb)`** busca el `user_id` en la tabla puente y agrega `tenant_id` como claim de nivel superior, más `user_role` solo como ayuda para la pantalla. No quita ningún claim obligatorio (`iss`, `aud`, `exp`, `sub`, `role`, `aal`, `session_id`…). Un usuario sin fila no recibe `tenant_id`, y el núcleo lo rechaza con 403, como en el ADR 0039.
- **El rol que autoriza sigue saliendo de `app_user.role`** (ADR 0042), buscado por `sub`. La columna `keycloak_subject` pasa a llamarse `idp_subject`, para no casarse con un proveedor. Así, un cambio de rol aplica en la siguiente petición, sin esperar a que venza el token.

### Qué cambia en cada pieza
| Pieza | Cambio |
| --- | --- |
| Núcleo | `CORE_OIDC_ISSUER_URI` = `https://<ref>.supabase.co/auth/v1`, algoritmo `ES256`, audiencia `authenticated` (la de Supabase) más la exigencia de que `role` = `authenticated`. Sigue `TenantFromTokenFilter` (claim `tenant_id`). Nueva regla `aal2` para `owner`. Ya no hay realm, clientes ni mapeadores. Para invitar usuarios, el núcleo usa la API de administración con `SUPABASE_SECRET_KEY` desde Secret Manager; la llave nunca llega al panel ni al navegador. |
| Panel | Se cambia `openid-client` por `@supabase/supabase-js` **del lado del servidor**: pantallas propias de inicio de sesión, alta de TOTP, restablecimiento e invitación, con Turnstile. Los tokens se quedan en la cookie `HttpOnly` sellada y `proxy.ts` sigue renovando; el navegador nunca ve un token. Se agregan la revisión de contraseñas filtradas y los límites de 12 h y 1 h. El rol sigue saliendo de `GET /me`. |
| Portal de autofactura | Sin cambio: es público y sin sesión (ADR 0091). Se despliega junto con el panel. |
| Caja | Sin cambio: PIN local con Argon2id y credencial de dispositivo `<tenantId>.<secreto>` (ADR 0054), que no pasa por Supabase Auth. |

### Desarrollo local y CI
- **Compose `core`:** se cambia Keycloak por la imagen oficial `supabase/auth`, fijada con versión y digest, contra el PostgreSQL local (esquema `auth`), con Mailpit para leer los correos. La migración del hook corre igual que en producción. No se usa `supabase start`, que levanta una docena de contenedores. El trabajo `Compose core` de CI sigue siendo obligatorio.
- **Pruebas del núcleo:** se cambia Keycloak en Testcontainers por un emisor de prueba que firma ES256 con la forma de los tokens de Supabase (rápido). Una prueba de contrato con `supabase/auth` real en Testcontainers ejecuta el hook y comprueba `tenant_id`, `aal` y el aislamiento por RLS.
- **Panel:** el proveedor falso de Playwright (ADR 0044) pasa a imitar los endpoints de Supabase Auth que usa el panel (`/token`, `/factors`, `/verify`, `/logout`). Turnstile usa sus llaves de prueba públicas.

## Consecuencias
- **$0** mientras haya menos de 50,000 MAU. Con más de uno o dos negocios, el plan Pro (25 USD) trae de una vez la revisión de filtradas, los límites de sesión y la base sin pausa.
- **Una pieza menos en producción**, y ninguna JVM extra que mantener. Si el proyecto de Supabase se pausa (ADR 0081), se pausa también el login. La caja no lo nota.
- **Poco lock-in:** los usuarios y sus hashes bcrypt están en nuestra base y el estándar es OIDC/JWT. Supabase Auth es código abierto y se puede alojar por cuenta propia. Para que el respaldo diario sirva también para irse, desde AUTH-07 incluye el esquema `auth` (hoy solo `public`, ADR 0083).
- **Los controles propios son código nuestro** (filtradas y límites de sesión), con sus pruebas. Si se pasa a Pro, se apagan y se borran.
- **Recuperación:** contraseña olvidada por correo, que pasa por el CAPTCHA y los límites. Supabase no da códigos de recuperación de TOTP, así que el dueño registra **dos factores** (dos teléfonos o el teléfono y un administrador de contraseñas). Si pierde los dos, sigue un procedimiento manual documentado: verificar la identidad y quitar los factores con la API de administración. Ese acto queda en la bitácora (ADR 0038).
- **Bitácora de Supabase de solo 24 horas en Free.** Por eso los eventos que importan (login del dueño, alta y baja de factores, invitaciones) los anota el núcleo en su bitácora de solo agregar.
- **Un JWT sigue sin revocarse al instante** (ADR 0039), ahora con tokens de 10 minutos. Desactivar a alguien corta enseguida las rutas con permiso, porque el rol sale de la base.
- **Las passkeys esperan** a que Supabase las saque del modo experimental.
- **Keycloak sale del Compose y de las pruebas** cuando termine AUTH-08. `infra/compose/keycloak/` y el realm se borran en esa tarea, no antes.

## Plan de migración (tareas)
| Tarea | Qué entrega | Horas |
| --- | --- | --- |
| **AUTH-01** · Supabase Auth con Terraform | Registro público apagado, correo confirmado, política de contraseñas, TOTP, ES256, token de 10 min, Turnstile, SMTP de Resend y redirecciones permitidas, todo declarado en `infra/terraform/` | 3 |
| **AUTH-02** · Tabla puente y hook del token | Migración con `auth_identity` (RLS más la política para `supabase_auth_admin`), `custom_access_token_hook` con sus permisos y `keycloak_subject` → `idp_subject`; prueba con `supabase/auth` real | 4 |
| **AUTH-03** · El núcleo valida tokens de Supabase | Emisor, ES256, audiencia y `role`, `aal2` obligatorio para `owner` (403 `mfa_required`), emisor de prueba ES256 en lugar de Keycloak en Testcontainers, eventos de login en la bitácora | 5 |
| **AUTH-04** · Login del panel con Supabase | Pantallas de inicio de sesión, TOTP, restablecimiento y cierre; tokens en la cookie sellada; `Sb-Forwarded-For`; Turnstile; límites de 12 h y 1 h; Playwright con el proveedor falso nuevo | 8 |
| **AUTH-05** · Invitaciones y contraseñas seguras | El dueño invita y da de baja desde el panel por el núcleo (API de administración con `SUPABASE_SECRET_KEY`), aceptación de la invitación con la revisión de filtradas, alta del primer dueño de un negocio | 4 |
| **AUTH-06** · Local y CI sin Keycloak | `supabase/auth` y Mailpit en el perfil `core` de Compose, `.env.example`, README y `Compose core` verde | 3 |
| **AUTH-07** · Respaldo y recuperación | `pg_dump` con los esquemas `public` y `auth`, prueba de restauración, guía de cuenta bloqueada o factores perdidos y de exportación de usuarios | 2 |
| **AUTH-08** · Retirar Keycloak | Borrar realm, imagen y variables `*_OIDC_*` que ya no se usan, actualizar `docs/permisos.md`, el README y los diagramas | 2 |

Total: **31 h**. El orden es AUTH-01 → 02 → 03 → 04/05 → 06 → 07 → 08. AUTH-06 puede ir junto con AUTH-03, porque las pruebas locales lo necesitan. El despliegue del panel en la nube sigue siendo su propia tarea (`pendiente.md`, «Panel y portal de autofactura en la nube») y depende de AUTH-04.

## Actualización (2026-12-21, AUTH-02)
Las dos preguntas abiertas se resolvieron con la documentación actual de Supabase (guías *JWTs*, *JWT fields* y *Custom Access Token Hook*, consultadas el 2026-12-21):

1. **Formato exacto de `iss`:** `https://<project_ref>.supabase.co/auth/v1`, sin diagonal final. Es el mismo valor que `CORE_OIDC_ISSUER_URI` y la base del JWKS (`<iss>/.well-known/jwks.json`). La audiencia de un usuario con sesión es `authenticated` (`anon` para anónimos, que aquí están apagados).
2. **¿Un claim propio de nivel superior sobrevive?** Sí. La guía dice que el hook puede agregar, quitar o cambiar claims, y Supabase solo revisa después que sigan los obligatorios; no exige que lo propio vaya en `app_metadata`. Por eso `tenant_id` y `user_role` van en el nivel superior, como decidió este ADR. `app_metadata` no se usa para el negocio: lo puede cambiar la API de administración fuera de la tabla puente, y queremos una sola fuente.

Detalle de lo implementado y una decisión más estricta (la cuenta sin vínculo no recibe token) en el [ADR 0118](0118-supabase-auth-en-terraform-hook-y-validacion-del-nucleo.md). Falta confirmarlo con un token real: lo hace la prueba de contrato con `supabase/auth` de AUTH-06.
