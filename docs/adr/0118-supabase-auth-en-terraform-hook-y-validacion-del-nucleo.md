# ADR 0118: Detalles de Supabase Auth en producción: configuración en Terraform, hook del token y validación en el núcleo

Estado: Aceptada (modo automático) · Fecha: 2026-12-21 · Completa el [ADR 0115](0115-inicio-de-sesion-en-produccion-con-supabase-auth.md) sin cambiar su decisión. Cubre AUTH-01, AUTH-02 y AUTH-03.

## Contexto
El ADR 0115 eligió Supabase Auth y dejó la configuración, el hook y la validación como tareas. Al implementarlas aparecieron detalles que el ADR no fijaba: qué se puede declarar con el proveedor de Terraform, qué hacer con lo que todavía no existe (el panel en la nube, el dominio del remitente) y cómo convive el emisor nuevo con Keycloak hasta AUTH-06. Cada punto se decidió con la opción recomendada, como pide el modo automático.

## AUTH-01 · Configuración con Terraform

### Lo que dice la documentación (consultada el 2026-12-21)
- El proveedor `supabase/supabase` (1.11.1 en el lock; la última es 1.12.1) tiene `supabase_settings`, cuyo atributo `auth` es un JSON con los mismos campos que `PATCH /v1/projects/{ref}/config/auth` de la Management API. **No tiene un recurso para las llaves de firma.**
- Las llaves se manejan con `POST /v1/projects/{ref}/config/auth/signing-keys` (`algorithm` = `ES256`, nace en `standby`) y `PATCH .../signing-keys/{id}` (`status` = `in_use`). Los cambios de estado se frenan unos 5 minutos.
- `password_required_characters` acepta cuatro valores exactos. El más fuerte exige minúsculas, mayúsculas, dígitos **y símbolos**.
- La revisión contra contraseñas filtradas (`password_hibp_enabled`) es solo de Pro.

### Decisiones
1. **Contraseñas con símbolos.** El ADR 0115 pedía minúsculas, mayúsculas y dígitos. Se usa el valor más fuerte, que también exige un símbolo, porque cuesta lo mismo y la familia guarda la contraseña en el teléfono. La revisión contra filtradas sigue siendo del panel (AUTH-05).
2. **La llave ES256 se activa con un script, no con Terraform.** Alternativas: `terraform_data` con `local-exec` (corre `curl` en la PC del dueño, sin estado real y frágil en Windows) o el dashboard a mano (sin registro de qué se hizo). Se eligió `infra/terraform/scripts/Enable-SupabaseEs256Key.ps1`: idempotente, lee el mismo `SUPABASE_ACCESS_TOKEN` que Terraform, nunca lo imprime ni lo guarda, y si Supabase frena el cambio pide repetirlo en 5 minutos. Primero importa el secreto viejo (HS256) como llave, para que los tokens ya emitidos sigan valiendo, y después pone la ES256 en uso. No espera los 20 minutos de caché del JWKS porque todavía nadie valida tokens de Supabase; en una rotación futura sí hay que esperarlos.
3. **SMTP de Resend opcional hasta que exista el dominio.** Si faltan `TF_VAR_resend_smtp_api_key` o `auth_email_sender`, Supabase sigue con su correo integrado, que basta mientras no haya invitaciones (AUTH-05). La llave es una variable `sensitive` que solo llega por el entorno; pasa por el estado de Terraform, igual que las contraseñas de la base, y por eso el estado sigue fuera de Git y en un bucket privado. Como el JSON completo queda marcado como sensible, el `plan` muestra `(sensitive value)` en vez del detalle una vez puesta la llave.
4. **Turnstile queda pendiente para AUTH-04.** Crear el widget es gratis y no exige un dominio propio en Cloudflare (se le escriben los nombres de host, y `localhost` sirve para probar), pero no hay a dónde apuntarlo: el panel no está en la nube. Además, con el CAPTCHA encendido Supabase rechaza todo inicio de sesión que no traiga un token de Turnstile, y el panel todavía no lo manda. Por eso `supabase_auth.tf` lo enciende solo cuando existe `TF_VAR_turnstile_secret_key`, y AUTH-04 crea el widget con el host del panel.
5. **Redirecciones:** `http://localhost:3000/**` siempre, y `<panel_url>/**` cuando se ponga la variable `panel_url` (solo `https://` y sin ruta, validado). `site_url` es el panel en la nube o, mientras no exista, el local.
6. **El hook no se enciende en AUTH-01.** Encenderlo antes de que exista la función haría fallar todo inicio de sesión. Lo enciende AUTH-02, después de que el Deploy cree la función.

## AUTH-02 · Tabla puente y hook del token

### Lo que dice la documentación (consultada el 2026-12-21)
- El hook recibe `user_id`, `claims` y `authentication_method`, y devuelve `{"claims": ...}` o `{"error": {"http_code", "message"}}`. Supabase revisa después que sigan los claims obligatorios (`iss`, `aud`, `exp`, `iat`, `sub`, `role`, `aal`, `session_id`, `email`, `phone`, `is_anonymous`).
- Los hooks de PostgreSQL tienen 2 segundos, corren dentro de una transacción y sus errores no se reintentan: se convierten en un error HTTP para la aplicación.
- Permisos que pide Supabase: `grant usage on schema public`, `grant execute` sobre la función a `supabase_auth_admin` y `revoke execute` a `authenticated` y `anon`. Recomienda no usar `security definer`, y que las tablas con RLS tengan una política para `supabase_auth_admin`.

### Decisiones
1. **El hook falla cerrado, y más estricto que el ADR 0115.** El ADR decía que una cuenta sin fila recibe un token sin `tenant_id` y el núcleo la rechaza. Ahora la cuenta sin vínculo, o vinculada a una persona inactiva, **no recibe token**: el hook devuelve 403 y Supabase no abre la sesión. Así, dar de baja a alguien también corta la renovación de su sesión en 10 minutos como máximo. Cualquier otro error (un `user_id` que no es UUID, un evento sin `claims`) aborta el token. El núcleo sigue rechazando un token sin `tenant_id` (defensa en profundidad).
2. **Solo el hook decide `tenant_id` y `user_role`:** si ya vienen en los claims, se quitan y se ponen los de la tabla. Los demás claims pasan sin cambio.
3. **`user_role` es solo para la pantalla.** El rol que autoriza sigue saliendo de `app_user.role` en cada petición (ADR 0042), así un cambio de rol aplica de inmediato.
4. **Sin llave foránea a `auth.users`.** Ese esquema es de Supabase y no existe en el PostgreSQL de pruebas ni en el local. Borrar la fila del vínculo al dar de baja una cuenta es parte de AUTH-05.
5. **`supabase_auth_admin` lee lo mínimo:** `auth_identity` completa y solo las columnas `id`, `tenant_id`, `role` y `active` de `app_user`, con políticas de solo lectura para ese rol. No puede escribir ni leer otra tabla. Las migraciones crean ese rol (sin login) cuando no existe, para que la misma migración corra en local y en CI.
6. **`search_path` vacío en la función** y nombres con esquema, para que nadie pueda cambiar qué tabla lee con un objeto de otro esquema.
7. **`keycloak_subject` pasa a `idp_subject`** en la misma migración, como pedía el ADR 0115.
8. **Pruebas sobre PostgreSQL normal.** La función es SQL puro, así que se prueba con Testcontainers y un `auth.users` de mentira, llamándola con `SET ROLE supabase_auth_admin` como lo hace Supabase. La prueba de contrato con la imagen real `supabase/auth` queda para AUTH-06, cuando esa imagen entre al Compose.

## AUTH-03 · El núcleo valida tokens de Supabase

### Opciones para convivir con Keycloak hasta AUTH-06
1. **Aceptar los dos emisores a la vez** (un `JwtIssuerAuthenticationManagerResolver`). Cómodo, pero en producción quedaría abierta una segunda puerta: cualquiera que levante un Keycloak con el nombre del realm esperado en una dirección alcanzable podría intentar colarse, y un error de configuración no se notaría.
2. **Un perfil de Spring por proveedor.** Funciona, pero mezcla el proveedor con el entorno (`prod`) y obliga a combinar perfiles en las pruebas.
3. **Una propiedad que elige un solo emisor por despliegue: `core.auth.provider`** = `keycloak` | `supabase`. **Elegida:** es la más segura (un solo emisor de confianza), se ve en la configuración y no depende del perfil. El valor por omisión es `keycloak` en local y CI, y `supabase` en el perfil `prod`; Terraform además pone `CORE_AUTH_PROVIDER=supabase` y `CORE_OIDC_ISSUER_URI` en Cloud Run. Un valor distinto de esos dos detiene el arranque, para que un error de dedo no caiga en otro emisor.

### Decisiones
1. **Validación de Supabase:** solo **ES256**, llaves del JWKS en `<iss>/.well-known/jwks.json` (Nimbus las guarda en memoria y las vuelve a pedir cuando llega un `kid` desconocido, así una rotación no necesita reiniciar), `iss` exacto, `aud` que incluya `authenticated`, `role` = `authenticated` (rechaza `anon` y `service_role`) y `exp` **obligatorio** con **30 s** de tolerancia de reloj (el valor de Spring es 60 s; con tokens de 10 minutos, 30 s bastan).
2. **Sin emisor configurado, el núcleo arranca y rechaza todo token** (y lo dice en el log). Se prefirió a detener el arranque porque las cajas sincronizan con su credencial de dispositivo y no deben quedarse sin núcleo por una variable faltante.
3. **`aal2` para el dueño en toda petición**, no solo en algunas rutas. El rol sale de `app_user` en cada petición, así que un encargado ascendido a dueño necesita el segundo factor desde la siguiente petición. La respuesta es 403 `{"error":"mfa_required"}` y queda en la bitácora como `access.denied` con `reason` = `mfa_required`. El panel sabe el nivel de su sesión por Supabase, así que no necesita `GET /me` para llevar al dueño al alta del factor. Con Keycloak no se exige, porque sus tokens no traen `aal`.
4. **El negocio sigue saliendo del claim `tenant_id`** con el mismo `TenantFromTokenFilter` (403 `tenant_required` sin él) y el rol de `app_user` por `idp_subject` = `sub`, así RLS no cambia.
5. **La caja no cambia:** la credencial `Device <tenantId>.<secreto>` (ADR 0054) y el alta con clave corta (ADR 0117) no pasan por el decodificador de JWT; una prueba lo comprueba con el proveedor `supabase`.
6. **Pruebas con tokens firmados aquí.** `SupabaseResourceServerTest` firma ES256 con una llave generada en la prueba y sirve su JWKS con un servidor HTTP local: válido, otro emisor, vencido, dentro de la tolerancia, sin `exp`, otra audiencia o rol, llave fuera del JWKS, HS256, sin `tenant_id`, dueño con `aal1` y con `aal2`, y la caja. Las pruebas con Keycloak real siguen hasta AUTH-06.
7. **Pendiente de AUTH-03 en el ADR 0115:** «eventos de login en la bitácora». El núcleo no ve los inicios de sesión, que pasan entre el panel y Supabase; se anotan cuando el panel inicie sesión por su servidor (AUTH-04).

## Consecuencias
- Toda la configuración de Auth vive en `supabase_auth.tf`, salvo la llave de firma (script) y las tres cosas que esperan al panel: `panel_url`, el SMTP y Turnstile.
- Si el proveedor agrega un recurso para las llaves de firma, el script se cambia por ese recurso con un `import`.
- Nada de esto se probó contra un proyecto real: no había credenciales en el entorno. Se comprobaron `terraform fmt` y `terraform validate`; el `plan` y el `apply` los corre el dueño (paso 15 de `docs/despliegue-en-la-nube.md`).
