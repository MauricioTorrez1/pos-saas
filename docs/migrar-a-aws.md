# Migrar a AWS (F4-23)

Guía paso a paso para mover el núcleo, el panel, la analítica, la base y los respaldos de Google Cloud + Supabase + R2 a AWS, **solo cuando se cumplan los disparadores** del [ADR 0168](adr/0168-plan-de-escalamiento-a-aws.md). Supabase Auth se queda donde está.

Piensa en esto como mudar la tienda a un local más grande: primero se pintan los letreros con la dirección nueva (dominio propio), después se ensaya la mudanza con cajas vacías (ensayo), y el día de la mudanza se cierra la puerta media hora, se pasa la mercancía (respaldo y restauración) y se cambia el letrero (DNS). El local viejo se queda cerrado pero intacto 30 días, por si hay que regresar.

> **Nunca** corras `terraform apply` desde una sesión de Claude ni desde CI. Todo `plan` y `apply` de esta guía lo corres tú, con tu sesión de AWS.

## Antes de empezar: lo que ya debe estar hecho
| | Qué | Dónde |
| --- | --- | --- |
| P1 | El núcleo responde en `https://api.<tu dominio>` y **todas las cajas se reconectaron** con esa dirección | ADR 0168; guía de la nube, paso 14 |
| P2 | El hook del token es HTTP y ya funciona contra Cloud Run | ADR 0168 |
| P3 | (Opcional) El núcleo guarda fotos en S3 | ADR 0168 |
| P4 | (Opcional) `backup-to-s3.sh` existe en la imagen de respaldos | ADR 0168 |
| P5 | El workflow de despliegue a ECS existe y está en verde con `workflow_dispatch` | ADR 0168 |
| — | El job **AWS cutover rehearsal** de `Backups` está en verde en `main` | GitHub → Actions |

Sin P1 el corte funciona igual, pero tendrás que reconectar **cada caja** con un código nuevo después del corte (F1 → F10). Las cajas siguen vendiendo mientras tanto.

## 0. Herramientas en tu PC
Las mismas de `docs/despliegue-en-la-nube.md` (Terraform 1.14, Docker, `age`), más la CLI de AWS:

```powershell
winget install --id Amazon.AWSCLI --exact
```

## 1. Confirmar el costo
Abre la [calculadora de AWS](https://calculator.aws/) y arma el tamaño que te toca según la tabla del ADR 0168 (chico, mediano o grande). Si la cifra difiere más de 20 % de la del ADR, actualiza el ADR antes de seguir.

## 2. Cuenta de AWS sin llaves de acceso
1. Crea la cuenta de AWS con un correo solo para esto y activa el segundo factor del usuario raíz. **No crees llaves de acceso del usuario raíz.**
2. En **IAM Identity Center**, crea tu usuario con el conjunto de permisos `AdministratorAccess` (solo para ti) y entra con:

```powershell
aws configure sso --profile pos-saas
```

```powershell
aws sso login --profile pos-saas
```

```powershell
$env:AWS_PROFILE = "pos-saas"
```

3. En **Billing → Cost allocation tags**, activa `Project`, `Environment` y `ManagedBy` (aparecen después del primer `apply`).

## 3. Estado remoto
Crea el bucket del estado (una sola vez; cambia `<cuenta>` por el número de tu cuenta, que da `aws sts get-caller-identity`):

```powershell
aws s3api create-bucket --bucket <cuenta>-pos-saas-tfstate --region us-east-1
```

```powershell
aws s3api put-bucket-versioning --bucket <cuenta>-pos-saas-tfstate --versioning-configuration Status=Enabled
```

```powershell
aws s3api put-public-access-block --bucket <cuenta>-pos-saas-tfstate --public-access-block-configuration BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true
```

Copia `infra/terraform-aws/backend.tf.example` a `infra/terraform-aws/backend.tf` (Git lo ignora), pon el nombre del bucket y:

```powershell
terraform -chdir=infra/terraform-aws init
```

## 4. Variables y certificado
1. Copia `infra/terraform-aws/terraform.tfvars.example` a `terraform.tfvars` y llénalo. Ningún valor es secreto.
2. Primero crea solo los repositorios de imágenes y el certificado, para poder subir imágenes y validar el dominio:

```powershell
terraform -chdir=infra/terraform-aws apply -target='aws_ecr_repository.app' -target='module.edge.aws_acm_certificate.main'
```

3. En la consola de ACM (o con `aws acm describe-certificate`) verás dos registros CNAME. Agrégalos en Cloudflare como **DNS only** (nube gris).

## 5. Primeras imágenes
Sube a ECR las mismas imágenes que corren hoy (la del commit de `main`), con la etiqueta del commit. Ejemplo para el núcleo; repite con `pos-web`, `pos-analytics`, `pos-migrations` (`FROM flyway/flyway:12.11.0` + `COPY services/core/src/main/resources/db/migration /flyway/sql`) y `pos-backup-tools` (`infra/backup`):

```powershell
aws ecr get-login-password | docker login --username AWS --password-stdin <cuenta>.dkr.ecr.us-east-1.amazonaws.com
```

```powershell
docker build --file services/core/Dockerfile --tag <cuenta>.dkr.ecr.us-east-1.amazonaws.com/pos-core:$(git rev-parse --short HEAD) .
```

```powershell
docker push <cuenta>.dkr.ecr.us-east-1.amazonaws.com/pos-core:$(git rev-parse --short HEAD)
```

Pon esas cinco direcciones en `terraform.tfvars`.

## 6. Aplicar todo y llenar los secretos
1. Revisa el plan completo. Debe crear, no cambiar ni borrar nada:

```powershell
terraform -chdir=infra/terraform-aws plan -out=aws.tfplan
```

```powershell
terraform -chdir=infra/terraform-aws apply aws.tfplan
```

El primer `apply` deja los servicios intentando arrancar sin secretos: es normal, se arreglan en el siguiente punto. Confirma el correo de suscripción a las alarmas que te llega de AWS.

2. Llena cada secreto **desde la terminal**, sin escribirlo en un archivo. Las contraseñas nuevas de `pos_app` y `pos_analytics` las generas aquí y las usas en el paso 9:

```powershell
$appPassword = -join ((48..57) + (65..90) + (97..122) | Get-Random -Count 40 | ForEach-Object { [char]$_ })
```

```powershell
aws secretsmanager put-secret-value --secret-id pos-production/core-db-password --secret-string $appPassword
```

Haz lo mismo con `analytics-db-password` (otra contraseña nueva, `$analyticsPassword`), `panel-session-secret` (el mismo valor que hoy en Google, o uno nuevo: cierra las sesiones abiertas) y `supabase-db-password` (la de `postgres` en Supabase, solo si vas a usar P4). Los opcionales (`core-supabase-secret-key`, `core-facturapi-api-key`, `core-auth-hook-secret`, `panel-supabase-secret-key`) llevan los mismos valores que en Google Cloud; enciende su variable `*_enabled` en `terraform.tfvars` y repite el `plan`/`apply`.

## 7. Ensayo en el RDS real, todavía vacío
El ensayo de CI usa un PostgreSQL normal; este prueba lo que solo tiene RDS. Se restaura **desde tu PC** por un túnel, así la llave privada de `age` nunca sale de tu equipo. Con la base de AWS **todavía vacía**:

1. Instala el [plugin de Session Manager](https://docs.aws.amazon.com/systems-manager/latest/userguide/session-manager-working-with-install-plugin.html) de la CLI de AWS.
2. Enciende el acceso de operador **solo por esta hora**: `operator_access_enabled = true` en `terraform.tfvars`, `plan` y `apply`. Habilita ECS Exec en el núcleo, que es la única tarea que ya alcanza a RDS.
3. Abre el túnel (deja esta ventana abierta). `<tarea>` sale de `aws ecs list-tasks --cluster pos-production --service-name pos-production-core`, `<runtime>` de `aws ecs describe-tasks` (`containers[0].runtimeId`) y `<host>` de `terraform output database_address`:

```powershell
aws ssm start-session --target "ecs:pos-production_<tarea>_<runtime>" --document-name AWS-StartPortForwardingSessionToRemoteHost --parameters "host=<host>,portNumber=5432,localPortNumber=15432"
```

4. En otra ventana, baja el respaldo más reciente de R2 (`daily/`) a una carpeta tuya y restaura con la imagen de respaldos, igual que el simulacro trimestral (guía de la nube, paso 13), pero con `SKIP_AUTH_RESTORE=1` y contra el túnel. La contraseña de `pos_master` está en el secreto de `terraform output database_master_secret_arn`; ponla en `$env:PGPASSWORD` sin mostrarla:

```powershell
docker run --rm -e PGPASSWORD -e PGHOST=host.docker.internal -e PGPORT=15432 -e PGUSER=pos_master -e PGDATABASE=postgres -e PGSSLMODE=require -e SKIP_AUTH_RESTORE=1 -e AGE_IDENTITY_FILE=/keys/backups.key -v "${HOME}\.age:/keys:ro" -v "${PWD}:/work" pos-backup-tools restore-backup.sh /work/<respaldo>.dump.age
```

5. Debe imprimir las mismas tablas, políticas y migraciones que el simulacro, y `pos_app` no debe ver negocios sin fijar uno.
6. Deja la base vacía para el corte: conectado por el túnel como `pos_master`, `drop schema public cascade; create schema public;`. **Solo** en la base de AWS, que todavía no recibe ventas; revisa dos veces que `PGHOST` sea `host.docker.internal` y el puerto 15432.
7. Apaga el acceso de operador (`operator_access_enabled = false`, `apply`) y quita la contraseña: `Remove-Item Env:PGPASSWORD`.

Anota cuánto tardó la restauración: es la ventana del corte.

## 8. Ensayo en tu PC (cuando cambien migraciones o respaldos)
Es el mismo que corre CI todos los días:

```powershell
bash infra/backup/test-aws-rehearsal.sh
```

Debe terminar con `AWS rehearsal passed: ... tables restored as a non-superuser in N s ...`. Resultado del 2026-12-28 en una PC con Docker Desktop: 113 tablas, 121 políticas y 58 migraciones restauradas por un usuario sin `SUPERUSER` ni `BYPASSRLS`, Flyway sin nada que aplicar y RLS intacta.

## 9. Día del corte (30 minutos, con la tienda cerrada o en hora baja)
**Qué ve la caja:** durante el corte el núcleo no acepta ventas; la caja sigue cobrando en efectivo sin internet (como siempre), guarda todo en su SQLite y lo sube cuando el núcleo vuelve. «Operaciones por subir» crece y luego baja a 0. Nadie toca la caja.

1. **Avisa** en el panel o por WhatsApp que el panel estará fuera 30 minutos.
2. **Congela escrituras** en el núcleo de Cloud Run para que nada se escriba en Supabase después del respaldo:

```powershell
gcloud run services update pos-core --region us-east1 --max-instances 0
```

Si tu versión de `gcloud` no acepta 0, quita el acceso público: `gcloud run services remove-iam-policy-binding pos-core --region us-east1 --member allUsers --role roles/run.invoker`.

3. **Respaldo final** con el workflow **Backups** (botón *Run workflow*). Espera el verde y baja el archivo de `daily/` de R2.
4. **Restaura en RDS** igual que en el paso 7 (acceso de operador, túnel y la misma imagen), con `SKIP_AUTH_RESTORE=1`: las cuentas se quedan en Supabase Auth. Apaga el acceso de operador al terminar el corte.
5. **Contraseñas** de los roles, como dueño de las tablas (`pos_master`, su contraseña está en el secreto de `terraform output database_master_secret_arn`):

```sql
alter role pos_app password '<el valor de $appPassword>';
alter role pos_analytics password '<el valor de $analyticsPassword>';
```

6. **Flyway** con la tarea de migración (`terraform output migrate_task_family`): debe decir `migrationsExecuted: 0`.
7. **Arranca los servicios** (ya tienen sus secretos):

```powershell
aws ecs update-service --cluster pos-production --service pos-production-core --force-new-deployment
```

Repite con `pos-production-web` y `analytics`. Espera a que la alarma `pos-production-core-down` pase a OK.

8. **Hook del token a AWS:** en `infra/terraform/terraform.tfvars`, la dirección del hook HTTP pasa a `https://api.<tu dominio>/internal/auth/token-hook` (P2) y aplicas `infra/terraform`. Prueba un inicio de sesión del panel.
9. **DNS:** en Cloudflare cambia los CNAME de `api` y `panel` a `terraform output load_balancer_dns_name`, **DNS only**, TTL de 1 minuto (bájalo un día antes).
10. **Verificación** (lista de abajo). Si algo falla y no se arregla en 10 minutos, **regresa** (siguiente sección).
11. **Cierra la ventana:** vuelve a subir el TTL a automático y avisa que el panel volvió.

### Lista de verificación
- [ ] `https://api.<dominio>/actuator/health` responde `UP` desde tu teléfono con datos móviles.
- [ ] Una caja: «Operaciones por subir» baja a 0 en menos de 5 minutos; la venta de prueba aparece en el panel.
- [ ] El panel inicia sesión con tu contraseña y tu segundo factor (Supabase Auth + hook HTTP).
- [ ] El resumen de ventas del día y el corte coinciden con lo que muestra la caja.
- [ ] «Análisis» del panel carga (la analítica privada responde por `analytics.pos.internal`).
- [ ] El portal de autofactura abre y encuentra un ticket de prueba.
- [ ] Una factura de prueba se timbra (si Facturapi está encendido).
- [ ] CloudWatch: ninguna alarma en ALARM; sin errores 5xx en los logs del núcleo.
- [ ] `pos_app` no ve negocios sin fijar uno (consulta del paso 7).
- [ ] El presupuesto de AWS Budgets existe y su pronóstico del mes es menor a `monthly_budget_usd`.

## 10. Regreso (rollback)
**Si todavía no hubo ventas nuevas en RDS** (el corte falló antes del paso 9.9 o justo después):

1. Regresa los CNAME de Cloudflare a como estaban.
2. Regresa el hook del token a Cloud Run (valor anterior en `infra/terraform`).
3. Descongela Cloud Run: `gcloud run services update pos-core --region us-east1 --max-instances 2` (o vuelve a dar `roles/run.invoker` a `allUsers`).
4. Las cajas suben lo pendiente a Supabase como si nada. RDS se queda vacío para el siguiente intento.

**Si ya hubo ventas en RDS:** respalda RDS con el mismo `create-backup.sh`, por el túnel del paso 7, y restáuralo en un **proyecto nuevo** de Supabase, nunca sobre el viejo (`restore-backup.sh` exige una base vacía y se detiene si no lo está). Después los pasos 1 a 3 apuntando al proyecto nuevo. La caja no pierde ventas: guarda cada operación hasta que el núcleo la confirma y el núcleo descarta los duplicados (ADR 0046).

## 11. Después del corte
- **Día 1:** el respaldo diario. Mientras P4 no exista, el job de GitHub sigue respaldando Supabase (solo cuentas útiles) y RDS hace sus respaldos automáticos de 7 días. Con P4, `backup_task_enabled = true`.
- **Semana 1:** revisa el costo diario en Cost Explorer contra la tabla del ADR.
- **Día 30:** si todo va bien, apaga Cloud Run, borra la base vieja de Supabase (no el proyecto: Auth vive ahí) y el bucket R2, y escribe el ADR que retira `infra/terraform/` de Google Cloud.
- **Cada trimestre:** el simulacro de restauración sigue igual, ahora contra un RDS de prueba.
