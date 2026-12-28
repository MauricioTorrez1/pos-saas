# Despliegue en la nube: guía paso a paso

Esta guía pone el núcleo en internet con costo de $0 (ADR 0081): **Cloud Run** corre el núcleo, **Supabase** guarda PostgreSQL y **Cloudflare R2** guarda los respaldos cifrados. Terraform crea casi todo; tú creas las cuentas, verificas la facturación y guardas las llaves. Ninguna contraseña ni token se escribe en un archivo del repositorio.

> Analogía: Terraform es el plano de la casa. Tú compras el terreno (las cuentas) y le das las llaves al albañil (los tokens en variables de entorno); él construye según el plano y anota en una libreta (el *state*, estado) qué construyó. Esa libreta tiene contraseñas, por eso nunca va a Git.

Todos los comandos son de PowerShell y se corren desde la raíz del repositorio, salvo que se diga otra cosa.

## 0. Herramientas en tu PC
> Corre **toda** la guía en PowerShell normal, **sin** «Ejecutar como administrador». `winget` se niega a instalar desde una ventana de administrador un programa que se instala por usuario, y ningún paso necesita permisos de administrador.

1. **Google Cloud CLI** (`gcloud`): instálalo desde https://cloud.google.com/sdk/docs/install. Al final del instalador deja marcado solo «Create Start Menu shortcut»: no corras `gcloud init`, porque te hace elegir o crear un proyecto y esta guía lo hace en orden.
2. **Terraform 1.14**: `winget install Hashicorp.Terraform`, o usa la imagen de Docker `hashicorp/terraform:1.14.9` como en CI.
3. **Docker Desktop**, que ya usas para Compose.
4. **GitHub CLI** (`gh`), que ya usas.

## 1. Cuenta de Google Cloud
1. Entra a https://console.cloud.google.com con tu cuenta de Google y acepta los términos.
2. Crea una **cuenta de facturación** (Billing) con tu tarjeta. Google la pide para verificar identidad; con el uso de la tienda el cobro es $0. Si te ofrece el crédito de prueba de 300 USD, no afecta al nivel gratuito permanente.
3. Crea un **proyecto**, por ejemplo `pos-saas-prod`. Anota su **ID** (puede llevar un número al final).
4. Inicia sesión en tu PC:

```powershell
gcloud auth login
```

```powershell
gcloud auth application-default login
```

```powershell
gcloud config set project TU-PROYECTO-ID
```

5. Liga la facturación al proyecto (si la consola no lo hizo) y anota el ID de la cuenta de facturación para la alerta de presupuesto:

```powershell
gcloud billing accounts list
```

```powershell
gcloud billing projects link TU-PROYECTO-ID --billing-account=XXXXXX-XXXXXX-XXXXXX
```

## 2. Cuenta de Supabase
1. Crea la cuenta en https://supabase.com (puedes entrar con GitHub). El plan **Free** no pide tarjeta.
2. Crea una **organización** en plan Free. No crees el proyecto a mano: lo crea Terraform.
3. Anota el **slug** de la organización: Dashboard > Organization settings > General.
4. Crea un **token personal**: Account > Access Tokens > Generate new token > enlace **Create legacy token**, con nombre `terraform`. Cópialo una sola vez a tu gestor de contraseñas.

## 3. Cuenta de Cloudflare y R2
1. Crea la cuenta en https://dash.cloudflare.com.
2. Entra a **R2 Object Storage** y actívalo. Cloudflare pide una tarjeta aunque el uso quede en los 10 GB gratuitos.
3. Anota el **Account ID** (columna derecha de la página de inicio de la cuenta).
4. Crea un **token de API para Terraform**: My Profile > API Tokens > Create Token > Custom token, con el permiso *Account · Workers R2 Storage · Edit* y solo tu cuenta. Guárdalo en tu gestor de contraseñas.

El token de R2 que usará el respaldo diario (llave de acceso S3) se crea en la tarea F0-25, con permiso solo sobre el bucket.

## 4. Los tokens van en variables de entorno, no en archivos
En cada ventana de PowerShell donde corras Terraform:

```powershell
$env:SUPABASE_ACCESS_TOKEN = [System.Net.NetworkCredential]::new('', (Read-Host -AsSecureString "Token de Supabase")).Password
```

```powershell
$env:CLOUDFLARE_API_TOKEN = [System.Net.NetworkCredential]::new('', (Read-Host -AsSecureString "Token de Cloudflare")).Password
```

Estas dos líneas funcionan en Windows PowerShell 5.1 y en PowerShell 7: piden el token sin mostrarlo y no lo guardan en el historial. Las variables viven solo en esa ventana; al cerrarla, desaparecen.

- **Token de Supabase:** *Generate new token* → en *Resource access* usa el enlace **Create legacy token**. Los tokens con alcance (*Project* u *Organization*) responden 403 al crear el proyecto. Ponle expiración de 90 días si la pantalla lo ofrece y borra los tokens que ya no uses.
- **Token de Cloudflare:** *Custom token* → *Start with an Account policy* → tu cuenta → *Workers R2 Storage: Edit* (Edit ya incluye leer), 90 días y sin filtro de IP, porque la IP de tu casa cambia.

Google no necesita variable: usa la sesión de `gcloud auth application-default login`.

## 5. Estado remoto (recomendado)
El estado local funciona, pero si se pierde tu PC se pierde la libreta. Para guardarlo en Cloud Storage con versiones:

```powershell
gcloud storage buckets create gs://TU-PROYECTO-ID-tfstate --location=us-east1 --uniform-bucket-level-access --public-access-prevention
```

```powershell
gcloud storage buckets update gs://TU-PROYECTO-ID-tfstate --versioning
```

Después copia `infra/terraform/backend.tf.example` a `infra/terraform/backend.tf` y cambia el nombre del bucket. Git ignora `backend.tf`, porque apunta a tus recursos. El bucket no es público (`--public-access-prevention`), Google lo cifra y guarda versiones, así que un `apply` equivocado se puede deshacer recuperando la versión anterior del estado. Si prefieres empezar con estado local, omite este paso: el archivo `terraform.tfstate` queda en `infra/terraform/`, ignorado por Git, y debes respaldarlo tú.

## 6. Aplicar Terraform
1. Copia `infra/terraform/terraform.tfvars.example` a `infra/terraform/terraform.tfvars` y llena el ID del proyecto, el slug de Supabase, el Account ID de Cloudflare y, si quieres la alerta, la cuenta de facturación.
2. Corre:

```powershell
terraform -chdir=infra/terraform init
```

```powershell
terraform -chdir=infra/terraform plan -out=tfplan
```

3. Lee el plan (*plan*: la lista de lo que va a crear, sin tocar nada todavía). Debe crear APIs, el repositorio de imágenes, dos cuentas de servicio, la federación con GitHub, dos secretos con su versión, el proyecto de Supabase, el bucket R2 con sus reglas y el servicio `pos-core` con una imagen de muestra. No debe destruir nada.

```powershell
terraform -chdir=infra/terraform apply tfplan
```

Al terminar, borra el plan. Un plan guardado lleva todos los valores del *state* contra el que se comparó, incluidas las contraseñas de la base en los `plan` siguientes. Git ya lo ignora (`tfplan`, `*.tfplan`), pero no debe quedarse en disco:

```powershell
Remove-Item infra\terraform\tfplan
```

Para revisar cambios más adelante sin guardar nada, usa `terraform -chdir=infra/terraform plan` sin `-out`.

Crear el proyecto de Supabase tarda unos minutos. Si el `apply` falla al leer el pooler (`supabase_pooler`), copia el host de Supabase > proyecto > **Connect** > **Session pooler** (algo como `aws-0-us-east-1.pooler.supabase.com`) a `supabase_pooler_host` en `terraform.tfvars` y repite `plan` y `apply`.

## 7. Revisar el servicio

```powershell
terraform -chdir=infra/terraform output core_url
```

Al abrir esa dirección ves la página de muestra de Cloud Run: el núcleo real llega con el primer despliegue (F0-25).

## 8. Primera migración y contraseña de `pos_app`
La migración V2 crea el rol `pos_app` sin contraseña (ADR 0035). Desde F0-25 el workflow de despliegue migra antes de cada versión; la contraseña de `pos_app` se fija **una sola vez**, después de la primera migración. Los comandos leen las contraseñas de `terraform output`, así no las ves ni las tecleas.

```powershell
$pooler = terraform -chdir=infra/terraform output -raw supabase_pooler_host
```

```powershell
$env:PGPASSWORD = terraform -chdir=infra/terraform output -raw migrator_db_password
```

```powershell
$migrator = terraform -chdir=infra/terraform output -raw migrator_db_user
```

Primera migración. Hazla **antes** de activar el despliegue automático: si el primer despliegue migra y `pos_app` todavía no tiene contraseña, la prueba de humo falla y el workflow regresa el tráfico a la versión anterior.

```powershell
docker run --rm -e FLYWAY_PASSWORD=$env:PGPASSWORD -v "${PWD}/services/core/src/main/resources/db/migration:/flyway/sql:ro" flyway/flyway:12.11.0 -url="jdbc:postgresql://${pooler}:5432/postgres?sslmode=require" -user="$migrator" migrate
```

Contraseña de `pos_app` (la variable de psql evita escribirla dentro del SQL):

```powershell
"ALTER ROLE pos_app PASSWORD :'pw';" | docker run --rm -i -e PGPASSWORD postgres:17 psql "host=$pooler port=5432 dbname=postgres user=$migrator sslmode=require" -v ON_ERROR_STOP=1 -v pw="$(terraform -chdir=infra/terraform output -raw app_db_password)"
```

```powershell
Remove-Item Env:PGPASSWORD
```

Comprueba que `postgres` puede respaldar tablas con RLS forzada (debe responder `t`):

```powershell
"select rolbypassrls from pg_roles where rolname = 'postgres';" | docker run --rm -i -e PGPASSWORD=$(terraform -chdir=infra/terraform output -raw migrator_db_password) postgres:17 psql "host=$pooler port=5432 dbname=postgres user=$migrator sslmode=require" -tA
```

### Contraseña de `pos_analytics` (desde F5-01)
La migración V33 crea `pos_analytics`, el rol de **solo lectura** con el que el servicio de analítica lee el núcleo (ADR 0119). Igual que `pos_app`, nace sin contraseña y la fijas **una sola vez**, después de que el despliegue que trae V33 migre. Genera una contraseña larga y guárdala en tu gestor de contraseñas; no la escribas en el repositorio ni en el SQL:

```powershell
$env:PGPASSWORD = terraform -chdir=infra/terraform output -raw migrator_db_password
```

```powershell
$analyticsPassword = -join ((48..57) + (65..90) + (97..122) | Get-Random -Count 32 | ForEach-Object { [char]$_ })
```

```powershell
"ALTER ROLE pos_analytics PASSWORD :'pw';" | docker run --rm -i -e PGPASSWORD postgres:17 psql "host=$pooler port=5432 dbname=postgres user=$migrator sslmode=require" -v ON_ERROR_STOP=1 -v pw="$analyticsPassword"
```

```powershell
Remove-Item Env:PGPASSWORD
```

Comprueba que el rol no puede saltarse RLS ni escribir (debe responder `f|t`):

```powershell
"select rolbypassrls, rolconfig @> '{default_transaction_read_only=on}' from pg_roles where rolname = 'pos_analytics';" | docker run --rm -i -e PGPASSWORD=$(terraform -chdir=infra/terraform output -raw migrator_db_password) postgres:17 psql "host=$pooler port=5432 dbname=postgres user=$migrator sslmode=require" -tA
```

Para usarlo, la analítica recibe la dirección **sin contraseña** y la contraseña aparte, en `ANALYTICS_DB_PASSWORD`. Con el *pooler* de Supabase el usuario lleva el id del proyecto, como el de `pos_app`:

```powershell
$env:ANALYTICS_DB_PASSWORD = $analyticsPassword
```

```powershell
uv run --directory services/analytics pos-analytics abc --tenant <id-del-negocio> --source "postgres://pos_analytics.<id-del-proyecto>@${pooler}:5432/postgres?sslmode=require"
```

Para rotarla, repite el `ALTER ROLE` con una contraseña nueva.

## 9. Comprobaciones finales
- La consola de Cloud Run muestra `pos-core` sano y con mínimo 0 instancias.
- Secret Manager muestra `core-db-url` y `core-db-password`, cada uno con una versión.
- R2 muestra el bucket `pos-saas-backups` con tres reglas de ciclo de vida.
- Billing > Budgets muestra la alerta “pos-saas: any spend”, si diste la cuenta de facturación.

## 10. Llave de cifrado de los respaldos (`age`)
Los respaldos se cifran con una llave pública que vive en el repositorio. Solo la llave privada, que **nunca** sube a Git ni a GitHub, puede abrirlos (ADR 0083).

> Analogía: la llave pública es un buzón con ranura: cualquiera puede meter cartas, nadie puede sacarlas. La privada es la única llave del buzón.

1. Instala `age` (`winget install FiloSottile.age`), cierra y abre PowerShell, y crea el par en tu carpeta de usuario (`C:\Users\<tú>`), fuera del repositorio:

```powershell
Set-Location $HOME; age-keygen -o pos-backup.key
```

   Desde age 1.3 la llave es **post-cuántica** (resiste computadoras cuánticas futuras): la pública empieza con `age1pq1` y mide casi 2,000 caracteres. Es normal. La imagen de respaldos usa age 1.4, que la entiende; el `age` de Debian (1.2) no.

2. Copia la línea `Public key: age1pq1...` (solo la parte `age1...`, en una sola línea) al final de `infra/backup/age-recipients.txt`, haz commit y PR.
3. Comprueba el par antes de guardarlo: cifra con la pública del repositorio y abre con tu privada. Debe imprimir `prueba`:

```powershell
"prueba" | age -a -R infra\backup\age-recipients.txt | age -d -i $HOME\pos-backup.key
```

4. Guarda `pos-backup.key` en tu gestor de contraseñas **y** en una USB que se quede en la tienda. Sin ella ningún respaldo se puede restaurar. Después bórrala de la PC:

```powershell
Remove-Item $HOME\pos-backup.key
```

## 11. Token de R2 para el respaldo
En Cloudflare > R2 > **Manage API tokens** > Create API token: permiso **Object Read & Write**, aplicado **solo** al bucket `pos-saas-backups`. Copia el *Access Key ID* y el *Secret Access Key*; van como secretos de GitHub en el paso 12.

## 12. Configurar GitHub
1. **Entorno con aprobación manual:** Settings > Environments > New environment `production` > *Required reviewers*: tú. Marca también *Prevent self-review* solo si otra persona puede aprobar.
2. **Variables del repositorio** (Settings > Secrets and variables > Actions > Variables). Los valores salen de `terraform -chdir=infra/terraform output`:

| Variable | De dónde sale |
| --- | --- |
| `GCP_PROJECT_ID` | Tu ID de proyecto |
| `GCP_REGION` | `output gcp_region` |
| `GCP_WORKLOAD_IDENTITY_PROVIDER` | `output workload_identity_provider` |
| `GCP_DEPLOYER_SERVICE_ACCOUNT` | `output deployer_service_account` |
| `GCP_ARTIFACT_REPOSITORY` | `output artifact_registry_repository` |
| `GCP_RUN_SERVICE` | `output core_service_name` |
| `SUPABASE_POOLER_HOST` | `output supabase_pooler_host` |
| `SUPABASE_PROJECT_REF` | `output supabase_project_ref` |
| `R2_ACCOUNT_ID` | Tu Account ID de Cloudflare |
| `R2_BUCKET` | `output backup_bucket` |
| `CORE_URL` | `output core_url` |

3. **Secretos del repositorio.** El de la base se pasa directo de Terraform a GitHub, sin que lo veas. Usa `--body` y no `| gh secret set`: en PowerShell 5.1 la tubería agrega un salto de línea invisible al final de la contraseña:

```powershell
gh secret set SUPABASE_DB_PASSWORD --body (terraform -chdir=infra/terraform output -raw migrator_db_password)
```

```powershell
gh secret set R2_ACCESS_KEY_ID
```

```powershell
gh secret set R2_SECRET_ACCESS_KEY
```

4. **Primer despliegue:** Actions > **Deploy** > *Run workflow*, y aprueba el entorno `production` cuando lo pida. Al final verás la dirección del núcleo y el job verde.
5. **Primer respaldo:** Actions > **Backups** > *Run workflow*. En R2 debe aparecer `daily/pos-saas-<fecha>.dump.age`.

Mientras falte algo de esto, los workflows **Deploy**, **Backups** y **Uptime** se saltan solos (aparecen grises o con un aviso), no fallan.

## 13. Simulacro de restauración (cada trimestre)
Un respaldo que nunca se restauró no es un respaldo. CI ya prueba cada día la ida y vuelta con datos de prueba (job *Backup restore test*); el simulacro prueba **tu** llave con **tu** respaldo real, en tu PC y nunca contra producción.

1. Descarga el respaldo más reciente de R2 (Dashboard > R2 > `pos-saas-backups` > `daily/`) a una carpeta fuera del repositorio, por ejemplo `C:\respaldos`.
2. Copia ahí también `pos-backup.key`.
3. Levanta un PostgreSQL 17 desechable y restaura con la imagen de herramientas:

```powershell
docker build -t pos-backup-tools infra/backup
```

```powershell
docker network create drill; docker run -d --name drill-db --network drill -e POSTGRES_PASSWORD=solo-simulacro postgres:17
```

Desde AUTH-07 el respaldo trae también las cuentas del inicio de sesión. Prepara el esquema `auth` como lo tendría un proyecto nuevo de Supabase (el mismo SQL de Compose y las migraciones de Supabase Auth):

```powershell
docker cp infra/compose/supabase-auth/setup-database.sql drill-db:/tmp/setup.sql; docker exec drill-db psql -U postgres -q -v auth_db_password=solo-simulacro -f /tmp/setup.sql
```

```powershell
docker run --rm --network drill -e GOTRUE_DB_DRIVER=postgres -e "GOTRUE_DB_DATABASE_URL=postgres://supabase_auth_admin:solo-simulacro@drill-db:5432/postgres?sslmode=disable" -e GOTRUE_JWT_SECRET=solo-simulacro -e API_EXTERNAL_URL=http://localhost -e GOTRUE_SITE_URL=http://localhost supabase/auth:v2.200.0 auth migrate
```

```powershell
docker run --rm --network drill -v C:\respaldos:/work -e PGHOST=drill-db -e PGUSER=postgres -e PGPASSWORD=solo-simulacro -e PGDATABASE=postgres -e AGE_IDENTITY_FILE=/work/pos-backup.key pos-backup-tools restore-backup.sh /work/NOMBRE-DEL-RESPALDO.dump.age
```

4. Debe imprimir algo como `tables: 52, policies: 51, migrations: 30` (el primer simulacro, el 2026-12-19, dio eso) y, con un respaldo de formato 2, `accounts: N, identities: N, factors: M`. Los roles propios de Supabase (`anon`, `authenticated`, `service_role`) se crean solos y sin acceso. Revisa a mano la última migración y, cuando la caja ya sincronice, que estén tus productos y las ventas de ayer (mientras no sincronice, 0 productos es lo esperado):

```powershell
docker exec drill-db psql -U postgres -c "select max(version::int) as migracion, (select count(*) from product) as productos from flyway_schema_history"
```

5. Borra todo al terminar (cierra antes cualquier programa conectado a `drill-db`):

```powershell
docker rm -f drill-db; docker network rm drill
```

**RPO** (*Recovery Point Objective*, cuánto puedes perder): hasta un día de datos del servidor; la caja conserva sus ventas en SQLite y las vuelve a sincronizar. **RTO** (*Recovery Time Objective*, cuánto tardas en volver): unos 30 minutos siguiendo este simulacro contra un proyecto nuevo de Supabase.

## 14. Conectar la caja (E1-82)
La caja vende sola sin internet; para que suba sus ventas al núcleo hay que **conectarla una vez** con un código de un solo uso ([ADR 0117](adr/0117-conectar-la-caja-con-qr-y-clave-corta.md)). Mientras no exista el inicio de sesión en producción, el código lo genera un comando que corres desde tu PC con el rol `migrator`; después lo dará el botón «Agregar caja» del panel.

**Antes:** el workflow **Deploy** con E1-82 debe haber terminado (aprobado en `production`), porque crea la migración V31. Ten la PC de la tienda a la mano: el código caduca en **15 minutos** y sirve **una sola vez**.

1. Desde la raíz del repositorio, al día con `main`, construye la imagen del núcleo (la primera vez tarda unos minutos):

```powershell
git pull
```

```powershell
docker build --file services/core/Dockerfile --tag pos-core .
```

2. Lee los datos de Terraform. La contraseña queda en una variable de entorno de esta ventana, no en un archivo ni en la pantalla:

```powershell
$pooler = terraform -chdir=infra/terraform output -raw supabase_pooler_host
```

```powershell
$migrator = terraform -chdir=infra/terraform output -raw migrator_db_user
```

```powershell
$core = terraform -chdir=infra/terraform output -raw core_url
```

```powershell
$env:BOOTSTRAP_DB_PASSWORD = terraform -chdir=infra/terraform output -raw migrator_db_password
```

3. Para que el QR se dibuje bien en la consola:

```powershell
[Console]::OutputEncoding = [Text.Encoding]::UTF8
```

4. Crea (si faltan) el negocio «Tlapalería», la sucursal `MATRIZ` y la caja `C1`, y pide el código. El comando dibuja el QR, imprime la clave (por ejemplo `K7M4-Q2XP`) con su hora de caducidad y guarda el QR también como `conectar-caja.png` en la carpeta donde estás:

```powershell
docker run --rm -e BOOTSTRAP_DB_PASSWORD -v "${PWD}:/work" --entrypoint java pos-core -cp core.jar io.github.mauriciotorrez1.pos.core.identity.StoreBootstrapCommand --db-url "jdbc:postgresql://${pooler}:5432/postgres?sslmode=require" --db-user $migrator --core-url $core --png /work/conectar-caja.png
```

Correrlo otra vez **no duplica nada**: reusa el negocio, la sucursal y la caja, y da un código nuevo para la misma caja (sirve si caducó, si reinstalaste la caja o si la desconectaste). Al conectar con el código nuevo, la caja recibe otra credencial y la anterior deja de servir. Para otros nombres usa `--tenant-name`, `--branch-code`, `--branch-name`, `--register-code` y `--register-name`.

5. Borra la contraseña de la ventana:

```powershell
Remove-Item Env:BOOTSTRAP_DB_PASSWORD
```

6. **En la caja:** entra como dueño (o un cajero con tu PIN), **F1 Administración → F10 Conectar a la nube**. Escanea el QR de la pantalla o de `conectar-caja.png` con la pistola, o **teclea la clave** (con o sin guion, en mayúsculas o minúsculas); si tecleas la clave, escribe también la dirección del núcleo (`$core`). Oprime **Enter** o **F2**. Debe decir «Caja conectada» y, en unos segundos, «Operaciones por subir» baja a 0. La primera vez sube todas las ventas guardadas desde que instalaste la caja, así que puede tardar unos minutos.

7. Borra `conectar-caja.png` cuando termines (ya no sirve, pero no lo dejes en el repositorio; `git status` no debe mostrarlo).

Si la caja dice «demasiados intentos», espera 15 minutos: el núcleo frena a quien prueba claves al azar. **F4 Desconectar** solo olvida la credencial en esa PC; la caja sigue vendiendo y guarda las ventas hasta que la conectes otra vez con un código nuevo.

## 15. Inicio de sesión con Supabase Auth (AUTH-01)
El panel va a iniciar sesión con Supabase Auth en el mismo proyecto de Supabase ([ADR 0115](adr/0115-inicio-de-sesion-en-produccion-con-supabase-auth.md) y [ADR 0118](adr/0118-supabase-auth-en-terraform-hook-y-validacion-del-nucleo.md)). Este paso deja lista la configuración: registro solo por invitación, correo confirmado, contraseñas de 12 caracteres o más con minúsculas, mayúsculas, dígitos y símbolos, TOTP (código de una app autenticadora), tokens de 10 minutos firmados con ES256 y redirecciones solo al panel. Todavía nadie inicia sesión: el panel lo usa desde AUTH-04.

**Antes:** aprueba y deja terminar los workflows **Deploy** pendientes. Desde AUTH-02, Terraform enciende un *hook* que la migración V32 crea (paso 16); si aplicas antes del Deploy, nadie puede iniciar sesión hasta que termine.

1. En una ventana de PowerShell, en la raíz del repositorio al día con `main`, pon el token de Supabase como en el paso 4 (y Google con `gcloud auth application-default login` si caducó). El de Cloudflare también, porque el `plan` lee todos los recursos.
2. **Opcional, solo si ya tienes el dominio verificado en Resend:** pon el remitente en `infra/terraform/terraform.tfvars` (`auth_email_sender = "no-reply@tu-dominio"`) y la llave de Resend en la ventana, sin mostrarla. Sin esto, Supabase usa su correo integrado, que solo te llega a ti; basta hasta AUTH-05.

```powershell
$env:TF_VAR_resend_smtp_api_key = [System.Net.NetworkCredential]::new('', (Read-Host -AsSecureString "Llave de Resend")).Password
```

3. Revisa el plan:

```powershell
terraform -chdir=infra/terraform plan -out=tfplan
```

Debe **crear** solo `supabase_settings.auth` y no destruir ni reemplazar nada. Si pusiste la llave de Resend, el detalle de `auth` sale como `(sensitive value)`: es normal.

4. Aplica y borra el plan:

```powershell
terraform -chdir=infra/terraform apply tfplan
```

```powershell
Remove-Item infra\terraform\tfplan
```

5. Activa la llave de firma ES256 (el proveedor de Terraform no la maneja). El script no cambia nada si ya está activa; si dice que Supabase frena los cambios, espera 5 minutos y córrelo otra vez:

```powershell
./infra/terraform/scripts/Enable-SupabaseEs256Key.ps1
```

Al final muestra una tabla: la llave `ES256` debe quedar `in_use` y la anterior (`HS256`) como `previously_used`.

6. Comprueba que el JWKS (las llaves públicas que usará el núcleo) ya publica la llave; debe mostrar `ES256`:

```powershell
(Invoke-RestMethod "https://$(terraform -chdir=infra/terraform output -raw supabase_project_ref).supabase.co/auth/v1/.well-known/jwks.json").keys | Select-Object alg, kid
```

7. Borra la llave de Resend de la ventana si la pusiste:

```powershell
Remove-Item Env:TF_VAR_resend_smtp_api_key -ErrorAction SilentlyContinue
```

En Supabase > Authentication > Sign In / Providers debe verse **Allow new users to sign up** apagado y **Confirm email** encendido. Turnstile (CAPTCHA) y la dirección del panel (`panel_url`) se agregan cuando el panel esté en la nube (AUTH-04).

## 16. Negocio y rol en el token (AUTH-02)
Cada vez que Supabase entrega o renueva un token, una función de la base (*hook*) le pone el negocio (`tenant_id`) y el rol, leídos de la tabla `auth_identity`. Una cuenta que no esté vinculada a una persona activa de un negocio **no recibe sesión** ([ADR 0118](adr/0118-supabase-auth-en-terraform-hook-y-validacion-del-nucleo.md)).

**El orden importa:** primero el Deploy, que crea la función con la migración V32; después Terraform, que la enciende. Al revés, Supabase no encuentra la función y ningún inicio de sesión funciona hasta que corra el Deploy.

1. Aprueba el workflow **Deploy** de AUTH-02 en el entorno `production` de GitHub y espera a que termine en verde.
2. Con los tokens del paso 4 en la ventana, revisa el plan. Debe **cambiar en su lugar** (`~ update in-place`) solo `supabase_settings.auth`:

```powershell
terraform -chdir=infra/terraform plan -out=tfplan
```

```powershell
terraform -chdir=infra/terraform apply tfplan
```

```powershell
Remove-Item infra\terraform\tfplan
```

3. En Supabase > Authentication > Hooks debe verse **Customize Access Token (JWT) Claims** activado con `public.custom_access_token_hook`.

## 17. El núcleo confía en Supabase (AUTH-03)
Desde AUTH-03 el núcleo en la nube acepta solo tokens de Supabase Auth de tu proyecto, firmados con ES256, y a un dueño le exige el segundo factor (TOTP) en cada petición ([ADR 0118](adr/0118-supabase-auth-en-terraform-hook-y-validacion-del-nucleo.md)). La caja no cambia: sigue con su credencial de dispositivo.

1. Aprueba el workflow **Deploy** de AUTH-03 en el entorno `production`. El orden con el punto 2 no importa: sin la dirección del emisor el núcleo arranca y rechaza cualquier token, y la caja sigue sincronizando.
2. Con los tokens del paso 4 en la ventana, aplica Terraform. Debe **cambiar en su lugar** solo `google_cloud_run_v2_service.core`, con dos variables nuevas, `CORE_AUTH_PROVIDER` y `CORE_OIDC_ISSUER_URI`:

```powershell
terraform -chdir=infra/terraform plan -out=tfplan
```

```powershell
terraform -chdir=infra/terraform apply tfplan
```

```powershell
Remove-Item infra\terraform\tfplan
```

3. Comprueba que el núcleo pide token y que la caja sigue subiendo ventas (F1 → F10 debe seguir «Conectada»):

```powershell
(Invoke-WebRequest "$(terraform -chdir=infra/terraform output -raw core_url)/me" -SkipHttpErrorCheck).StatusCode
```

Debe responder `401`. (En Windows PowerShell 5.1, que no tiene `-SkipHttpErrorCheck`, el comando muestra un error con «401 (Unauthorized)»: también está bien.)

## 18. Login del panel con Supabase (AUTH-04)
El panel ya sabe iniciar sesión con Supabase Auth ([ADR 0122](adr/0122-login-del-panel-con-supabase-auth.md)): correo y contraseña, código TOTP (obligatorio para el dueño), restablecimiento por correo y cierre de sesión, todo desde su servidor. Este paso deja lista la parte de Supabase; el panel en sí se despliega con F0-20.

1. Con los tokens del paso 4 en la ventana, aplica Terraform. Debe **cambiar en su lugar** solo `supabase_settings.auth`: enciende `security_sb_forwarded_for_enabled` y cambia las plantillas de los correos de restablecimiento e invitación para que lleven al panel:

```powershell
terraform -chdir=infra/terraform plan -out=tfplan
```

```powershell
terraform -chdir=infra/terraform apply tfplan
```

```powershell
Remove-Item infra\terraform\tfplan
```

2. **Cuando despliegues el panel (F0-20, paso 22)**, crea en Supabase > Settings > API Keys una llave secreta nueva solo para el panel (nómbrala `panel`), para poder revocarla sin tocar otras. Ponla en el gestor de secretos del host del panel, **nunca** en un archivo del repositorio ni en una variable `NEXT_PUBLIC_`. Las variables del panel son:

| Variable | Valor |
| --- | --- |
| `PANEL_SUPABASE_URL` | `https://<ref>.supabase.co` (`terraform -chdir=infra/terraform output -raw supabase_project_ref`) |
| `PANEL_SUPABASE_PUBLISHABLE_KEY` | La llave publicable (`sb_publishable_...`) de Settings > API Keys |
| `PANEL_SUPABASE_SECRET_KEY` | La llave secreta `panel` (`sb_secret_...`). Sin ella todos los visitantes comparten el límite por IP |
| `PANEL_TRUSTED_PROXY_HOPS` | `1` en Cloud Run |
| `PANEL_TURNSTILE_SITE_KEY` | Vacía hasta crear el widget de Turnstile con la dirección del panel |
| `PANEL_BASE_URL`, `PANEL_CORE_API_URL`, `PANEL_SESSION_SECRET` | Como en local (`apps/web/.env.example`), con la dirección pública del panel y del núcleo |

3. Pon `panel_url` en `infra/terraform/terraform.tfvars` con la dirección del panel y aplica otra vez, para que los enlaces de los correos lleven ahí.

## 19. Reentrenamiento semanal del pronóstico (F5-18)
Cada domingo a las 03:00 (hora de la Ciudad de México) un *Cloud Run Job* (tarea de Cloud Run que corre y termina, sin servidor encendido) reentrena el pronóstico de cada negocio que le indiques. Lo arranca *Cloud Scheduler* (el cron administrado de Google). Lee el núcleo con el rol de solo lectura `pos_analytics` y guarda los modelos y su `metadata.json` en un *bucket* (contenedor de archivos) de Cloud Storage. Todo cabe en el nivel gratuito (ADR 0124). Necesitas haber hecho antes la contraseña de `pos_analytics` del paso 8.

**1. Crea el bucket, el secreto vacío y el repositorio de imágenes.** Con `retrain_enabled` todavía en `false` (su valor por omisión), aplica:

```powershell
terraform -chdir=infra/terraform apply
```

**2. Guarda la contraseña de `pos_analytics` en Secret Manager.** Terraform crea el secreto **sin valor** a propósito: así la contraseña nunca pasa por el estado de Terraform. Usa la misma que fijaste en el paso 8:

```powershell
$analyticsPassword | gcloud secrets versions add analytics-db-password --data-file=-
```

**3. Construye y sube la imagen de analítica.** El job usa la misma imagen del servicio (`--target api`); la etiqueta es el *commit* que estás subiendo:

```powershell
$registry = terraform -chdir=infra/terraform output -raw analytics_artifact_registry_repository
```

```powershell
$image = "$registry/analytics:$(git rev-parse --short HEAD)"
```

```powershell
gcloud auth configure-docker us-east1-docker.pkg.dev
```

```powershell
docker build --target api -t $image services/analytics
```

```powershell
docker push $image
```

**4. Enciende el job.** Agrega a `infra/terraform/terraform.tfvars` la imagen que subiste y los negocios a reentrenar (sus UUID, los mismos de `tenant_id`), y vuelve a aplicar:

```hcl
retrain_enabled     = true
analytics_job_image = "us-east1-docker.pkg.dev/<proyecto>/pos-analytics/analytics:<commit>"
retrain_tenant_ids  = ["<id-del-negocio>"]
```

```powershell
terraform -chdir=infra/terraform apply
```

**5. Córrelo una vez a mano** para no esperar al domingo:

```powershell
gcloud run jobs execute pos-forecast-retrain --region us-east1 --wait
```

Lee el resumen: es una línea por negocio, con su estado (`trained`, `no_sales` o `failed`), si le falta historia (`insufficient_history`), el error porcentual ponderado (*WAPE*) y qué modelo quedó como campeón o retador:

```powershell
gcloud logging read 'resource.type="cloud_run_job" AND resource.labels.job_name="pos-forecast-retrain" AND jsonPayload.message:"forecast tenant="' --limit 20 --format "value(jsonPayload.message)"
```

Y revisa que los artefactos llegaron al bucket:

```powershell
gcloud storage ls --recursive "gs://$(terraform -chdir=infra/terraform output -raw forecast_artifacts_bucket)/" | Select-Object -First 20
```

**Para cuidar el nivel gratuito:** el repositorio `pos-analytics` guarda una sola imagen, pero comparte los 0.5 GB gratis de Artifact Registry con las imágenes del núcleo. Revisa de vez en cuando cuánto ocupan los dos (la suma de `sizeBytes` debe quedar por debajo de 500 000 000):

```powershell
gcloud artifacts repositories list --location us-east1 --format "table(name,sizeBytes)"
```

Si un negocio nuevo empieza a vender, agrega su UUID a `retrain_tenant_ids` y aplica de nuevo. Para una imagen nueva, repite el paso 3 y cambia `analytics_job_image`.
## 20. Invitaciones y primer dueño (AUTH-05)
El dueño invita desde el panel (pantalla **Personas**) y el **núcleo** manda la invitación con la API de administración de Supabase. La llave secreta de esa API vive solo en Secret Manager y solo la lee el núcleo: nunca llega al panel ni al navegador ([ADR 0122](adr/0122-login-del-panel-con-supabase-auth.md)). Antes de que alguien pueda invitar, el primer dueño de cada negocio se vincula a mano, una vez.

1. Aprueba el workflow **Deploy** de AUTH-05 y, con los tokens del paso 4 en la ventana, aplica Terraform. Debe **crear** el secreto vacío `core-supabase-secret-key` y su permiso de lectura para el núcleo; el servicio de Cloud Run todavía no cambia:

```powershell
terraform -chdir=infra/terraform plan -out=tfplan
```

```powershell
terraform -chdir=infra/terraform apply tfplan
```

```powershell
Remove-Item infra\terraform\tfplan
```

2. En Supabase > Settings > API Keys crea una llave secreta nueva solo para el núcleo (nómbrala `core`), distinta de la `panel` del paso 18, para poder revocar una sin tocar la otra. **Tú** la pegas en tu terminal: el comando la lee sin mostrarla y la manda directo a Secret Manager, sin dejarla en un archivo, en el historial ni en el estado de Terraform:

```powershell
$key = Read-Host -AsSecureString "Llave secreta core de Supabase"
```

```powershell
[System.Net.NetworkCredential]::new('', $key).Password | gcloud secrets versions add core-supabase-secret-key --data-file=-
```

```powershell
Remove-Variable key
```

3. Pon `core_invitations_enabled = true` en `infra/terraform/terraform.tfvars` y aplica otra vez (los mismos tres comandos del punto 1). Ahora el plan **cambia** el servicio `pos-core`: agrega `SUPABASE_URL` y `SUPABASE_SECRET_KEY` (este último desde el secreto). Cloud Run rechaza una revisión cuyo secreto no tiene versión, por eso el orden importa.

4. **Vincula al primer dueño** (una vez por negocio; el negocio ya existe desde el paso 14):
   1. En Supabase > Authentication > Users > **Add user > Send invitation**, escribe el correo del dueño. El correo lleva al panel (`/auth/confirm`), así que debe estar desplegado (F0-20) y `panel_url` puesto (paso 18). Si aún no lo está, puedes hacer este paso después; el enlace dura 24 horas y se puede reenviar.
   2. En Supabase > **SQL Editor**, abre el contenido de [`infra/supabase/link-first-owner.sql`](../infra/supabase/link-first-owner.sql), cambia solo `CORREO_DEL_DUENO`, `NOMBRE_DEL_DUENO` y, si tu negocio no se llama «Tlapalería», el nombre, y córrelo. Debe decir «Owner linked». Si el dueño ya existía como persona en la caja (con PIN), el script lo reusa para no duplicarlo. Correrlo otra vez no cambia nada.
   3. El dueño abre el enlace del correo, oprime **Continuar**, registra su TOTP y elige su contraseña. Desde ahí invita a los demás en **Personas**.

**Comprobación:** en **Personas** aparece el dueño con «(tú)». Invita a una cuenta de prueba tuya: debe llegar el correo y la persona debe aparecer «Con cuenta». Después **Dar de baja**: queda «Dada de baja», ya no puede entrar y su cuenta desaparece de Supabase > Authentication > Users.

**Si la llave se filtra:** revócala en Supabase > Settings > API Keys, crea otra y repite el punto 2 (agrega una versión nueva) y después despliega una revisión nueva del núcleo para que la lea. Destruye la versión vieja con `gcloud secrets versions destroy <número> --secret=core-supabase-secret-key`.

## 20. Respaldo de las cuentas y recuperación (AUTH-07)
Desde AUTH-07 el respaldo diario guarda, además de `public`, las cuentas de Supabase Auth: `auth.users`, `auth.identities` y `auth.mfa_factors` (correo, hash de la contraseña y secreto del TOTP, todo dentro del archivo cifrado con `age`). Supabase Free no da respaldos descargables, así que sin esto perder el proyecto obligaría a invitar a todos otra vez ([ADR 0125](adr/0125-supabase-auth-local-respaldo-y-retiro-de-keycloak.md)).

1. Después de fusionar AUTH-07, corre **Backups** a mano (Actions > Backups > *Run workflow*). El registro del paso *Back up* debe decir `... and 2 dump(s)`. Si falla con `permission denied` en una tabla de `auth`, avísame: es lo único que no se pudo probar sin el proyecto real.
2. En el siguiente simulacro (paso 13) prepara también el esquema `auth`, como dice ahí, y revisa que aparezca `accounts: ...`.
3. **Exportar la lista de quién puede entrar** (para auditar o para invitar a todos en otro proveedor). Sale un CSV con correos, negocio, rol y número de factores, sin contraseñas ni secretos. Con la cadena de conexión del paso 8 en las variables `PG*` de la ventana:

```powershell
docker run --rm -v C:\respaldos:/work -e PGHOST -e PGPORT -e PGUSER -e PGPASSWORD -e PGDATABASE -e PGSSLMODE=require pos-backup-tools export-users.sh /work/usuarios.csv
```

   El CSV tiene datos personales: déjalo en `C:\respaldos`, nunca en el repositorio ni en un chat, y bórralo cuando termines.
4. **Si alguien pierde su teléfono con el TOTP**, sigue [recuperar-segundo-factor.md](recuperar-segundo-factor.md): identidad confirmada en persona y `scripts/remove-totp-factor.sh`.

## 21. El Data API de Supabase, cerrado (SEC-01)
Supabase avisó el 2026-12-20 de `rls_disabled_in_public`: dos tablas de `public` sin RLS quedaban al alcance de cualquiera con la URL del proyecto a través del Data API ([ADR 0129](adr/0129-esquema-public-cerrado-al-data-api-de-supabase.md)). Nada de este sistema usa el Data API.

1. **Ya mismo, en el tablero** (no espera al despliegue): Supabase → proyecto `pos-saas` → menú izquierdo **Integrations** → **Data API** (o directo `https://supabase.com/dashboard/project/<ref>/integrations/data_api/overview`) → apaga **Enable Data API** y confirma. Si en **Settings** de esa misma integración ves **Automatically expose new tables**, apágalo también.
2. **Aprueba el Deploy del núcleo** que corre la migración **V36** (Actions → Deploy → *Review deployments* → *Approve*).
3. **Aplica Terraform** para que el Data API apagado quede declarado:

```powershell
terraform -chdir=infra/terraform plan
```

   El plan debe cambiar solo `supabase_settings.auth` (el bloque `api` con `db_schema = "pg_pgrst_no_exposed_schemas"`). Si muestra algo más, detente y avísame. Si está bien:

```powershell
terraform -chdir=infra/terraform apply
```

4. **Confirma en Advisors:** Supabase → proyecto → **Advisors** → **Security Advisor** → **Rerun linter** (o *Refresh*). `rls_disabled_in_public` («RLS Disabled in Public») ya no debe aparecer para `event_publication` ni para `flyway_schema_history`. Puede quedar un aviso informativo de «RLS Enabled No Policy» para `flyway_schema_history`: es a propósito, solo su dueño la lee.
5. **Comprueba que el API no responde** (la llave publicable no es secreta; está en Settings → API Keys). Debe responder un error, nunca filas:

```powershell
curl.exe -s "https://<ref>.supabase.co/rest/v1/event_publication?select=id&limit=1" -H "apikey: <llave publicable>"
```

## 22. Panel y portal de autofactura en la nube (F0-20, F2-01)
El panel y el portal de autofactura (`/factura`) son la misma app de Next.js, así que viven en **un** servicio de Cloud Run, `pos-web`, que escala a cero como el núcleo ([ADR 0130](adr/0130-panel-y-portal-de-autofactura-en-cloud-run.md)). Su dirección es `https://pos-web-<número de proyecto>.us-east1.run.app`; Terraform la conoce antes de crear el servicio, así que la pone en el panel y en Supabase Auth en el mismo `apply`. Necesitas haber hecho los pasos 18 y 20 (puntos 1 a 3).

**1. Crea el widget de Turnstile (gratis, sin dominio propio).** Saca el número de proyecto:

```powershell
gcloud projects describe (gcloud config get-value project) --format "value(projectNumber)"
```

En el panel de Cloudflare > **Turnstile** > *Add widget*: nombre `pos-panel`, *hostname* `pos-web-<ese número>.us-east1.run.app`, modo **Managed**. Copia la **llave del sitio** (pública) y deja abierta la página para la **llave secreta**.

**2. Primer `apply`: repositorio, secretos vacíos y permisos.** Con `web_enabled` todavía en `false` y los tokens del paso 4 en la ventana:

```powershell
terraform -chdir=infra/terraform plan -out=tfplan
```

```powershell
terraform -chdir=infra/terraform apply tfplan
```

```powershell
Remove-Item infra\terraform\tfplan
```

Debe **crear** el repositorio `pos-web`, la cuenta `pos-web-runtime`, los secretos `panel-session-secret`, `panel-supabase-secret-key` y `core-facturapi-api-key` (vacíos) y sus permisos, y **cambiar en su lugar** la limpieza del repositorio `pos-core`, que ahora guarda una sola imagen.

**3. Pon los secretos desde tu terminal.** Ninguno pasa por el estado de Terraform ni por un chat. El secreto de la cookie de sesión lo genera tu PC; nadie lo ve:

```powershell
$bytes = [byte[]]::new(48); [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
```

```powershell
$tmp = New-TemporaryFile; [System.IO.File]::WriteAllText($tmp.FullName, [Convert]::ToBase64String($bytes))
```

```powershell
gcloud secrets versions add panel-session-secret --data-file="$($tmp.FullName)"; Remove-Item $tmp; Remove-Variable bytes
```

La llave de **prueba** de Facturapi (Facturapi > Desarrolladores > API Keys > *Test secret key*, empieza con `sk_test_`). La llave real (`sk_live_`) espera la revisión de la contadora. Se escribe en un archivo temporal y no por tubería, porque en PowerShell 5.1 la tubería agrega un salto de línea que rompería la llave:

```powershell
$key = Read-Host -AsSecureString "Llave de PRUEBA de Facturapi (sk_test_...)"
```

```powershell
$tmp = New-TemporaryFile; [System.IO.File]::WriteAllText($tmp.FullName, [System.Net.NetworkCredential]::new('', $key).Password)
```

```powershell
gcloud secrets versions add core-facturapi-api-key --data-file="$($tmp.FullName)"; Remove-Item $tmp; Remove-Variable key
```

**4. Segundo `apply`: el servicio.** Agrega a `infra/terraform/terraform.tfvars` (la llave publicable está en Supabase > Settings > API Keys; las dos llaves de aquí son públicas):

```hcl
web_enabled                    = true
panel_supabase_publishable_key = "sb_publishable_..."
panel_turnstile_site_key       = "<llave del sitio de Turnstile>"
core_facturapi_enabled         = true
```

La llave **secreta** de Turnstile va solo en la ventana, como los tokens del paso 4:

```powershell
$env:TF_VAR_turnstile_secret_key = Read-Host "Llave secreta de Turnstile"
```

Aplica con los tres comandos del punto 2. Ahora el plan debe **crear** el servicio `pos-web` (con la imagen de ejemplo de Google) y su permiso público, **cambiar** `pos-core` (agrega `FACTURAPI_API_KEY` desde el secreto) y **cambiar** `supabase_settings.auth` (dirección del panel en `site_url` y en las redirecciones, y la CAPTCHA encendida; sale como *sensitive value*). Anota la dirección:

```powershell
terraform -chdir=infra/terraform output -raw web_url
```

**5. Variables de GitHub y primer despliegue.**

```powershell
gh variable set GCP_WEB_SERVICE --body (terraform -chdir=infra/terraform output -raw web_service_name)
```

```powershell
gh variable set GCP_WEB_ARTIFACT_REPOSITORY --body (terraform -chdir=infra/terraform output -raw web_artifact_registry_repository)
```

Después Actions > **Deploy web** > *Run workflow* y aprueba `production`. El job construye la imagen, la despliega y pide `/auth/sign-in`, `/factura` y `/reparacion`; si alguna no da 200, regresa el tráfico a la revisión anterior. Desde aquí cada fusión que toque `apps/web` pide tu aprobación igual que el núcleo.

**6. Revisa el tamaño.** Los tres repositorios comparten los 0.5 GB gratis de Artifact Registry; la suma de `sizeBytes` debe quedar por debajo de 500 000 000 (se espera ~440 MB: núcleo ~170, analítica ~210, panel ~60):

```powershell
gcloud artifacts repositories list --location us-east1 --format "table(name,sizeBytes)"
```

**7. Vincula al primer dueño** (AUTH-05). Haz el punto 4 del paso 20: invítalo en Supabase > Authentication > Users > *Send invitation*, corre [`infra/supabase/link-first-owner.sql`](../infra/supabase/link-first-owner.sql) en el SQL Editor (debe decir «Owner linked»), y el dueño abre el enlace del correo, que ya lleva a la dirección del punto 4.

**8. Prueba de humo con TOTP.**
1. Abre la dirección de `web_url` (siempre esa, no la `...-ue.a.run.app`: la cookie de sesión es de un solo host) y entra a `/auth/sign-in`. Debe verse el cuadro de Turnstile.
2. Inicia sesión con el correo y la contraseña del dueño, escribe el código de 6 dígitos de tu app de autenticación y llegas a `/dashboard`, con tu negocio y el rol `owner`. Si dice que el núcleo no responde, espera unos segundos: estaba dormido (arranque en frío) y vuelve a cargar.
3. Abre **Personas**: debe aparecer el dueño con «(tú)».
4. Abre `<web_url>/factura` en una ventana privada (sin sesión): debe verse el portal. Con el código de un ticket de una venta de prueba, factúralo con un RFC de prueba de Facturapi: la factura sale **sin valor fiscal** porque la llave es de prueba.
5. Abre `<web_url>/reparacion` en la misma ventana privada (F2-24, [ADR 0137](adr/0137-consulta-publica-del-estado-de-una-reparacion.md)): con el folio de una orden de reparación ya sincronizada y el teléfono que se capturó debe verse su estado; con otro teléfono, «No encontramos una reparación con ese folio y ese teléfono». No necesita variables ni secretos nuevos: usa `SELF_INVOICE_SECRET` del núcleo y la misma dirección del núcleo que `/factura`, y requiere el Deploy del núcleo con V40.

**«Análisis» en la nube** necesita la API de analítica como servicio: es el paso 23.

**Opcional: IP real de cada visitante.** Sin la llave secreta `panel`, todos los visitantes comparten el límite de intentos de Supabase. Con pocas personas no importa; cuando haya más, crea la llave `panel` (paso 18), agrégala a `panel-supabase-secret-key` igual que la de Facturapi en el punto 3, pon `panel_forward_ip_enabled = true` y aplica. Es la séptima versión activa de Secret Manager: unos 0.06 USD al mes.

**Si un secreto se filtra o lo rotas:** agrega una versión nueva como en el punto 3, despliega una revisión nueva (Actions > **Deploy web** o **Deploy** > *Run workflow*) y **destruye la versión vieja** (`gcloud secrets versions destroy <número> --secret=<secreto>`) para no pasar de las 6 versiones activas gratis. Rotar `panel-session-secret` cierra todas las sesiones del panel.

**Para pasar a facturas reales** (solo cuando la contadora lo apruebe): agrega la llave `sk_live_` como versión nueva de `core-facturapi-api-key`, destruye la de prueba y despliega el núcleo.

## 23. API de analítica en la nube (F5-19)
La pantalla «Análisis» del panel y la lectura de catálogos en papel leen la API de analítica (`services/analytics`). Este paso la despliega como un servicio de Cloud Run **privado** que escala a cero (ADR 0133): nadie en internet puede llamarlo, solo el panel. Reutiliza la imagen, el secreto `analytics-db-password` y el *bucket* del job del paso 19, así que no agrega versiones de Secret Manager ni ocupa más Artifact Registry. Necesitas los pasos 19 (imagen subida y contraseña en el secreto) y 22 (panel en la nube).

**1. Enciende el servicio.** En `infra/terraform/terraform.tfvars`, con `analytics_job_image` ya puesto desde el paso 19, agrega la línea y deja `panel_analytics_api_url` vacío:

```hcl
analytics_api_enabled = true
```

Aplica y revisa el plan antes de escribir `yes`: debe crear `pos-analytics` (servicio y cuenta `pos-analytics-api`), sus permisos y cambiar la revisión del panel (`PANEL_ANALYTICS_API_URL` y `PANEL_ANALYTICS_CLOUD_RUN_AUTH`). **No** debe aparecer ningún `allUsers` para `pos-analytics`.

```powershell
terraform -chdir=infra/terraform apply
```

**2. Comprueba que es privado.** Sin token, Cloud Run debe responder 403:

```powershell
curl.exe -s -o NUL -w "%{http_code}" "$(terraform -chdir=infra/terraform output -raw analytics_api_url)/health"
```

**3. Configura GitHub** para el workflow **Deploy analytics** (las variables de Workload Identity, región y proyecto ya existen del paso 12). `GCP_ANALYTICS_RETRAIN_JOB` es el job del paso 19: el workflow lo mueve a cada imagen nueva, porque el repositorio guarda una sola. Si todavía no encendiste el job (`retrain_enabled`), salta esa variable y ponla cuando lo enciendas.

```powershell
gh variable set GCP_ANALYTICS_SERVICE --body (terraform -chdir=infra/terraform output -raw analytics_api_service_name)
```

```powershell
gh variable set GCP_ANALYTICS_ARTIFACT_REPOSITORY --body (terraform -chdir=infra/terraform output -raw analytics_artifact_registry_repository)
```

```powershell
gh variable set GCP_ANALYTICS_RETRAIN_JOB --body (terraform -chdir=infra/terraform output -raw forecast_retrain_job)
```

**4. Primer despliegue.** Actions > **Deploy analytics** > *Run workflow* y aprueba en `production`. La prueba de humo espera 200 en `/health` con el token del *deployer*, 401 en `/model-health` sin token del dueño y 403 sin ningún token. Si falla, el tráfico regresa a la revisión anterior y el job no cambia de imagen.

**5. Prueba en el panel.** Entra como dueño a `<web_url>/analytics`. Debe verse la tarjeta **Salud del modelo**: si el job del paso 19 ya corrió, con la fecha del entrenamiento; si no, «todavía no tiene un pronóstico». La primera carga puede tardar unos 15 s (arranque en frío de las dos apps).

**6. Revisa el tamaño** como en el punto 6 del paso 22: tras cada despliegue la imagen anterior de `pos-analytics` vive hasta una semana, así que la suma puede pasar unos días de 500 MB por centavos.

**Lo que queda fuera:** sin `ANTHROPIC_API_KEY` las explicaciones de «Lento movimiento» salen de plantillas ($0) y la lectura de catálogos en papel dice que falta la llave (sería la séptima versión activa de Secret Manager). La caja no usa esta API en la nube: sigue con su analítica local.

## 24. Fotos de recepción de reparaciones (F2-18)

Las fotos que la caja toma al recibir un equipo van a un bucket **privado** de Supabase Storage del mismo proyecto ([ADR 0164](adr/0164-fotos-de-recepcion-en-almacenamiento-privado.md)). No hay secreto nuevo: el núcleo usa `SUPABASE_URL` y `SUPABASE_SECRET_KEY`, los mismos de las invitaciones (paso 20), y crea el bucket solo con la primera foto. No hay Terraform que aplicar: el proveedor de Supabase no maneja buckets.

1. **Confirma que las invitaciones están encendidas** (`core_invitations_enabled = true` en `terraform.tfvars`, paso 20). Sin ellas el núcleo responde 503 a las fotos y la caja las guarda hasta que haya llave; no se pierde ninguna.
2. **Aprueba el Deploy del núcleo** con la migración **V62** antes de instalar la caja con la migración local 55.
3. **Toma una foto de prueba** en la caja conectada (Reparaciones → una orden → «Elegir archivo»). En un minuto debe decir «Respaldada en la nube».
4. **Revisa que el bucket sea privado:** Supabase → proyecto → **Storage** → `repair-photos` debe mostrar el candado (*Private*), con límite de 2 MB y solo `image/jpeg`, `image/png` e `image/webp`. En **Storage → Policies** no debe haber ninguna política para `repair-photos`: así solo el núcleo, con la llave secreta, lee y escribe. Si ves *Public*, cámbialo a privado en *Edit bucket* y avisa.
5. **Comprueba que no hay acceso directo:** abre en una ventana privada `https://<ref>.supabase.co/storage/v1/object/public/repair-photos/<cualquier ruta>`; debe responder un error, nunca una imagen.

Para otro ambiente (pruebas), usa otro proyecto o pon `CORE_REPAIR_PHOTOS_BUCKET` con otro nombre. El respaldo diario de la base **no** copia las fotos (1 GB gratis en Storage, sin respaldo propio).

## Mantenimiento
- **Rotar la contraseña de `pos_app`:** `terraform -chdir=infra/terraform apply -replace=random_password.app`, repite el `ALTER ROLE` del paso 8 y despliega una revisión nueva para que Cloud Run lea el secreto nuevo.
- **Rotar la contraseña de `pos_analytics`:** repite el `ALTER ROLE` del paso 8 y agrega la nueva con `gcloud secrets versions add analytics-db-password --data-file=-`. Después desactiva la versión anterior (`gcloud secrets versions disable <número> --secret analytics-db-password`) para no pasar de las 6 versiones activas gratis. El job lee `latest` en cada corrida.
- **Supabase pausado:** Dashboard > proyecto > Restore. Pasa si en una semana no hubo respaldo ni peticiones.
- **Nunca** subas `terraform.tfstate` ni `terraform.tfvars`; `.gitignore` ya los cubre y el check “Sensitive files” lo vigila. `backend.tf` solo tiene el nombre del bucket y puede quedarse fuera de Git también.
- **Crecer a AWS:** cuando se cumplan los disparadores del [ADR 0168](adr/0168-plan-de-escalamiento-a-aws.md) (40 negocios, 15 peticiones/s, 6 GB de base o 110 USD al mes), sigue [`docs/migrar-a-aws.md`](migrar-a-aws.md). Antes, el siguiente paso es Supabase Pro.
