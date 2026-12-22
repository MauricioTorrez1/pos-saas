# ADR 0125: Supabase Auth en local y en CI, respaldo de las cuentas y retiro de Keycloak

Estado: Aceptada (modo automático) · Fecha: 2026-12-21 · Completa el [ADR 0115](0115-inicio-de-sesion-en-produccion-con-supabase-auth.md) y el [ADR 0118](0118-supabase-auth-en-terraform-hook-y-validacion-del-nucleo.md) sin cambiar su decisión. Cubre AUTH-06; AUTH-07 y AUTH-08 se agregan abajo cuando se hagan.

## Contexto
Producción ya valida tokens de Supabase Auth, pero el perfil `core` de Compose, CI y las pruebas del núcleo seguían con Keycloak. Así, lo que se prueba no es lo que corre en la nube: otro emisor, otro algoritmo (RS256), sin hook y sin segundo factor. AUTH-06 pide el mismo servidor de Supabase en local.

## AUTH-06 · Local y CI sin Keycloak

### Lo que se comprobó con la imagen real (`supabase/auth` v2.200.0, 2026-12-21)
- **ES256 sí funciona en local.** `GOTRUE_JWT_KEYS` recibe un arreglo de JWK: la llave EC con `key_ops` `sign` firma, y `/.well-known/jwks.json` publica solo su parte pública. Una llave `oct` (HS256) con `key_ops` `verify` sirve para la llave `service_role` y **no** se publica. Es el mismo arreglo que tiene producción después de `Enable-SupabaseEs256Key.ps1` (llave ES256 en uso y el secreto viejo solo para verificar).
- Con `GOTRUE_JWT_KEYS`, GoTrue ya no acepta un token HS256 firmado solo con `GOTRUE_JWT_SECRET`: el secreto tiene que estar en el arreglo.
- Sus migraciones necesitan el esquema `auth` (no lo crean), un rol `supabase_auth_admin` con login y un rol `postgres` al que dan `SELECT`. En un proyecto de Supabase ya existen.
- El hook `pg-functions://postgres/public/custom_access_token_hook` se lee al iniciar sesión, no al arrancar: si la función todavía no existe, GoTrue arranca y el inicio de sesión falla con 500 (falla cerrado).
- Sin `GOTRUE_JWT_DEFAULT_GROUP_NAME=authenticated`, el `role` del token sale vacío y el núcleo lo rechaza. Da un aviso de «obsoleto», pero el Compose de Supabase lo sigue usando.
- El TOTP real lleva la sesión a `aal2` y la renovación la conserva.

### Decisiones
1. **Tres servicios nuevos en el perfil `core`:** `supabase-auth-db` (de una sola vez, con la misma imagen de PostgreSQL), `supabase-auth` (puerto 9999) y `mailpit` (bandeja en 8025). Alternativas: la CLI de Supabase (`supabase start`) levanta 10 contenedores, pide su propio PostgreSQL y no convive con el de Compose; o un script de `docker-entrypoint-initdb.d`, que solo corre con el volumen vacío. Se eligió el servicio de una sola vez porque es idempotente y arregla también los volúmenes ya creados.
2. **Mismo archivo para Compose y pruebas:** `infra/compose/supabase-auth/setup-database.sql` crea `postgres` (sin login) si falta, da login a `supabase_auth_admin` (o lo crea, si la V32 todavía no corrió), le pone `search_path = auth` y crea el esquema. Las pruebas lo corren con `psql` dentro del contenedor, así no se desvían.
3. **Configuración igual a `supabase_auth.tf`:** registro público apagado, correo confirmado, contraseñas de 12+ con símbolos, reautenticación para cambiar la contraseña, TOTP, tokens de 10 minutos, rotación del refresh token con 10 s de gracia y el hook. Diferencias a propósito: el emisor es `http://localhost:9999` (sin `/auth/v1`, porque no hay Kong enfrente); el correo va a Mailpit; los límites de peticiones se dejan como en producción, salvo en las pruebas, donde todos los inicios de sesión salen de la misma IP.
4. **Las llaves locales las genera `scripts/create-dev-env.sh`** con OpenSSL: la ES256 (leída del DER de P-256, cuyo formato es fijo y se revisa), el secreto HS256 y una llave `service_role` de 10 años, como las de un proyecto de Supabase. Viven solo en `.env`, que no entra a Git; `.env.example` las deja vacías.
5. **`core.auth.provider` pasa a `supabase` por omisión** y el emisor local por omisión es `http://localhost:9999`. El perfil `prod` deja el emisor **sin** valor por omisión, para que un despliegue sin `CORE_OIDC_ISSUER_URI` rechace todo token en vez de confiar en `localhost`. `CORE_AUTH_PROVIDER=keycloak` sigue funcionando hasta AUTH-08, porque el panel en local todavía inicia sesión con Keycloak hasta que se fusione AUTH-04.
6. **`core.auth.jwk-set-uri` opcional** (`CORE_AUTH_JWK_SET_URI`). Vacío es `<iss>/.well-known/jwks.json`, como antes. Hace falta en las pruebas: el `iss` se fija antes de arrancar el contenedor y el puerto publicado se conoce después. El `iss` se sigue comparando exacto.
7. **Pruebas del núcleo con Supabase real.** `SecuredApiTest` (la base de unas 15 clases) crea la cuenta con la API de administración, el `app_user` y la fila de `auth_identity`, e inicia sesión de verdad; el dueño además da de alta un TOTP para llegar a `aal2`. Como el hook ya no da token a una cuenta inactiva o sin vínculo, esas personas inician sesión primero y después se desactivan o se borra su vínculo: así se sigue probando que el núcleo rechaza un token emitido antes del cambio (defensa en profundidad). `SupabaseAuthContractTest` cubre el contrato: token válido con su negocio, renovación, cuentas sin token, dueño sin y con segundo factor, y que la llave `service_role` no entra al núcleo. `KeycloakResourceServerTest` se queda con `core.auth.provider=keycloak` hasta AUTH-08.
8. **CI:** el trabajo «Compose core» espera también a `supabase-auth` y `mailpit`, y `scripts/check-local-auth.sh` revisa que el JWKS tenga solo una llave pública ES256, que el registro público responda `signup_disabled`, que una invitación llegue a Mailpit y que, sin el hook del núcleo, no se emita token.
9. **Sin cambios** en RLS ni en la credencial de dispositivo de la caja (ADR 0054, ADR 0117).

## AUTH-07 · Respaldo y recuperación

### Contexto
El respaldo diario (ADR 0083) solo guardaba el esquema `public`. Las cuentas viven en `auth` (correo, hash de la contraseña, factores TOTP). Supabase Free no da respaldos que el dueño pueda descargar ni restaurar, así que perder el proyecto obligaría a invitar otra vez a todos y a dar de alta cada factor. La tabla puente `auth_identity` sí estaba en el respaldo, pero sin las cuentas a las que apunta.

### Opciones
1. **Confiar en el respaldo de Supabase.** En Free no existe para el dueño. Descartada.
2. **Volcar todo el esquema `auth`.** Trae tablas, funciones y sesiones que Supabase crea y migra por su cuenta; restaurarlas en un proyecto nuevo choca con las suyas.
3. **Solo los datos de `auth.users`, `auth.identities` y `auth.mfa_factors`.** **Elegida:** es lo que hace falta para que cada persona vuelva a entrar con su contraseña y su factor. El esquema lo vuelve a crear Supabase (o `auth migrate` en el simulacro). Sesiones y tokens de renovación se dejan fuera: la gente inicia sesión otra vez.

### Decisiones
1. **Formato 2 del respaldo:** un `tar` cifrado con `age` con `public.dump` y `auth.dump` (solo datos, `pg_dump` los ordena por sus llaves foráneas). `restore-backup.sh` sigue leyendo el formato 1 (un solo volcado), y la prueba lo comprueba.
2. **Restaurar cuentas solo en un `auth` vacío y ya creado por Supabase Auth.** Sin `auth.users` el script se detiene y explica qué hacer; `SKIP_AUTH_RESTORE=1` restaura solo `public`. Las cuentas van en una segunda transacción, después de `public`.
3. **`test-round-trip.sh`** prepara origen y destino con el mismo `setup-database.sql` de Compose y `auth migrate` de la misma imagen de GoTrue, siembra una cuenta con identidad, factor TOTP y vínculo, y compara conteos y un `md5` de hashes y secretos. También restaura un respaldo de formato 1 en un PostgreSQL sin `auth`. Los respaldos ya cifrados siguen protegidos igual: el hash bcrypt y el secreto TOTP solo viajan dentro del archivo `age`.
4. **Exportación de usuarios** (`infra/backup/export-users.sh`): CSV con correo, negocio, rol, activo, correo confirmado, fechas y número de factores verificados. **Nunca** hashes, secretos ni tokens. Escribe con permisos solo para el dueño y no sobreescribe; el CSV tiene correos (datos personales) y no va a Git.
5. **Factor perdido:** `scripts/remove-totp-factor.sh` borra los factores de una cuenta con la API de administración, después de confirmar la identidad **en persona** ([guía](../recuperar-segundo-factor.md)). Pide la llave secreta sin mostrarla y obliga a escribir el correo otra vez. Comprobado con la imagen real: al borrar el factor, las sesiones abiertas bajan a `aal1` en su siguiente renovación, y el núcleo responde `mfa_required` al dueño hasta que dé de alta otro. Se recomienda registrar dos factores por persona.

### Sin comprobar
- Que el rol `postgres` de un proyecto de Supabase pueda **leer** las tres tablas con `pg_dump` (las migraciones de GoTrue le dan `SELECT`, así que debería) y **escribir** en ellas al restaurar en un proyecto nuevo. Si la restauración de cuentas falla por permisos, se corre como `supabase_auth_admin` o con la ayuda de soporte. Se sabrá con el primer respaldo de formato 2 y el siguiente simulacro.
- La llave secreta nueva (`sb_secret_...`) contra la API de administración de producción: en local se probó la llave `service_role` (JWT). El script manda la nueva solo en `apikey`.

## Consecuencias
- Local, CI y producción usan el mismo servidor de identidad, el mismo algoritmo y el mismo hook; una diferencia de configuración se nota en las pruebas y no en la nube.
- El perfil `core` usa unos 60 MiB más de imágenes (GoTrue y Mailpit). Keycloak sale en AUTH-08.
- Después de actualizar, cada desarrollador corre `bash scripts/create-dev-env.sh` para recibir las cuatro variables nuevas; el volumen de PostgreSQL no se borra.
