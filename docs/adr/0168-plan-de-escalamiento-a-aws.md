# ADR 0168: Plan probado para escalar a AWS: cuándo, a qué arquitectura y cómo regresar

Estado: Aceptada (modo automático) · Fecha: 2026-12-28 · Concreta F4-23. No cambia el ADR 0081 hoy: la producción sigue en Cloud Run, Supabase y R2 hasta que se cumplan los disparadores de abajo. Se apoya en los ADR [0081](0081-nucleo-en-cloud-run-y-base-en-supabase.md), [0083](0083-despliegue-automatico-y-respaldos-cifrados.md), [0115](0115-inicio-de-sesion-en-produccion-con-supabase-auth.md), [0118](0118-supabase-auth-en-terraform-hook-y-validacion-del-nucleo.md), [0125](0125-supabase-auth-local-respaldo-y-retiro-de-keycloak.md) y [0164](0164-fotos-de-recepcion-en-almacenamiento-privado.md).

## Contexto
Hoy todo cuesta $0 al mes (ADR 0081). Eso se acaba en cuanto haya varios negocios: Supabase Free tiene 500 MB y se pausa, Cloud Run regala 2 millones de peticiones al mes y Secret Manager ya está en su límite de 6 versiones activas. La ficha F4-23 pide un plan **probado** para pasar a AWS, con el costo por negocio medido. Este ADR fija cuándo vale la pena, a qué arquitectura, cuánto cuesta en tres tamaños, qué pasa con Supabase Auth y cómo regresar. El código está en `infra/terraform-aws/` y la guía paso a paso en [`docs/migrar-a-aws.md`](../migrar-a-aws.md).

## Lo que se comprobó (documentación consultada el 2026-12-28)
- **AWS App Runner cerró a clientes nuevos el 30 de abril de 2026.** Las cuentas que ya lo usaban siguen, pero no tendrá funciones nuevas y AWS recomienda ECS. Una cuenta nueva del dueño ya no puede crearlo, así que queda descartado aunque era la opción más parecida a Cloud Run.
- **Los hooks de Supabase Auth pueden ser HTTP** (además de funciones de PostgreSQL), firmados con un secreto del estándar Standard Webhooks (`v1,whsec_...`). Esto resuelve el único acoplamiento fuerte entre Auth y la base (ver «Supabase Auth»).
- **El usuario maestro de RDS no es superusuario** (`rds_superuser` no es `SUPERUSER`). El ensayo de este ADR comprueba que la restauración de `public` funciona igual con un rol dueño de la base, sin `SUPERUSER` ni `BYPASSRLS`: `pg_dump` pone `ENABLE ROW LEVEL SECURITY` en la sección *post-data*, después de los datos.
- **`pg_dump` 17 escribe `SET transaction_timeout`**, que un servidor 16 rechaza. Supabase ya corre PostgreSQL 17 (ADR 0081), así que el destino es **RDS PostgreSQL 17**, no 16: así los respaldos del ADR 0083 se restauran sin tocarlos. El `CLAUDE.md` dice 16 porque ese era el plan original; las migraciones no usan nada que cambie entre las dos versiones.

## Disparadores: cuándo vale la pena moverse
El primer paso de crecimiento **no** es AWS: es Supabase Pro (25 USD) y `min_instance_count = 1` en Cloud Run, como ya dice el ADR 0081. AWS conviene cuando el costo de seguir crece más que el de moverse, o cuando se necesita algo que Supabase y Cloud Run no dan. Se mueve cuando se cumplan **dos** de estos durante **dos meses seguidos**, o **uno** de los marcados como «duro»:

| # | Disparador | Umbral | Por qué ese número |
| --- | --- | --- | --- |
| 1 | Negocios activos | ≥ 40 (≈ 80 cajas) | A partir de ahí el tamaño chico de AWS cuesta menos de 2.50 USD por negocio |
| 2 | Carga del núcleo | ≥ 15 peticiones/s sostenidas en la hora pico, o p95 > 800 ms | Cloud Run regala 2 M de peticiones al mes (≈ 0.8/s de promedio); a 15/s se paga casi todo y con arranques en frío |
| 3 | Tamaño de la base | ≥ 6 GB (75 % de los 8 GB de Supabase Pro) | Pasar de 8 GB en Supabase Pro cobra disco y el plan de cómputo siguiente (Small, 15 USD más) |
| 4 | Conexiones | ≥ 150 de las 200 del pooler de Supabase | Sin margen para dos revisiones del núcleo a la vez durante un despliegue |
| 5 | Gasto mensual en Google Cloud + Supabase + R2 | ≥ 110 USD | Es lo que cuesta el tamaño chico de AWS completo, con base dedicada |
| 6 | Límites gratuitos rebasados | Cloud Run (180,000 vCPU-s), Secret Manager (6 versiones), Supabase Free (500 MB, 5 GB de salida) rebasados **y ya en Supabase Pro** | Antes de Pro, la respuesta es Pro |
| 7 (duro) | Un cliente pide red privada, contrato de nivel de servicio o datos en México | Cualquier contrato firmado | Supabase no ofrece región en México; AWS tiene `mx-central-1` |
| 8 (duro) | Supabase pausa o pierde el proyecto dos veces en un trimestre | 2 incidentes | La caja vende sin internet, pero el panel y las facturas no |

El panel de uso de Cloud Run, el de Supabase y la alerta de presupuesto (ADR 0081) dan estos números; se revisan el día primero junto con el respaldo mensual.

## Arquitectura destino

```
Cloudflare DNS (api.<dominio>, panel.<dominio>)
        │ CNAME
        ▼
Application Load Balancer (HTTPS, ACM)  ── regla por host ──┐
        │                                                    │
   ECS Fargate: pos-core (8080)                 ECS Fargate: pos-web (8080)
        │  ▲ Cloud Map: analytics.pos.internal ◄──────────────┘
        │  └─ ECS Fargate: analytics (8000) ── EFS (pronósticos) ── tarea semanal (EventBridge Scheduler)
        ▼
RDS PostgreSQL 17 (subred privada, TLS obligatorio, RLS igual) ◄── tarea de Flyway (Deploy) y tarea de respaldo
S3: respaldos (daily/ 30 d, monthly/ 365 d)  ·  S3: fotos de reparación  ·  Secrets Manager  ·  CloudWatch + alarmas
Supabase Auth (se queda) ── hook HTTP firmado ──► pos-core
```

| Pieza | Hoy | En AWS | Por qué |
| --- | --- | --- | --- |
| Núcleo, panel, analítica | Cloud Run | **ECS Fargate**, una tarea por servicio en el tamaño chico, detrás de **un solo ALB** con reglas por nombre | Sin servidores que parchar, igual que Cloud Run. Un ALB compartido ahorra ~16 USD por servicio. La analítica no está en el ALB: solo el panel la alcanza, por su grupo de seguridad y un nombre privado de Cloud Map (reemplaza el token de identidad de Cloud Run del ADR 0133) |
| Base | Supabase PostgreSQL 17 | **RDS PostgreSQL 17**, subred privada, `rds.force_ssl=1`, cifrada, recuperación a un punto en el tiempo de 7 días | Mismos roles (`pos_app` sin `BYPASSRLS`), mismas políticas y el mismo `SET LOCAL app.tenant_id` (ADR 0035): **RLS no cambia**. La contraseña maestra la genera y rota RDS en Secrets Manager; nunca pasa por Terraform |
| Migraciones | Flyway en el workflow, por el pooler | Flyway como **tarea de ECS** que lanza el Deploy (`aws ecs run-task`) | La base es privada: GitHub no la alcanza |
| Respaldos | `pg_dump` en GitHub Actions → R2 | Mismo contenedor como **tarea programada** → **S3** con las mismas reglas por prefijo; además los respaldos automáticos de RDS | Mismo formato 2, misma llave `age`, mismo simulacro |
| Fotos de reparación | Supabase Storage | **S3** privado, versionado | Mismo modelo: solo el núcleo lee y escribe |
| Secretos | Secret Manager (6 versiones gratis) | **Secrets Manager**, uno por valor, leídos por ARN por el rol de ejecución de cada tarea | Permiso por secreto, como el ADR 0081 |
| Despliegue | WIF de Google | **OIDC de GitHub** → rol que solo acepta el entorno `production` | Sin llaves de acceso |
| Observabilidad | Uptime de GitHub y logs de Cloud Run | **CloudWatch Logs** (30 días), alarmas de 5xx, de servicio caído, de CPU y de disco de RDS → correo; presupuesto de AWS Budgets | OpenTelemetry sigue igual: el destino OTLP (Grafana Cloud o un colector ADOT) es una variable de entorno cuando llegue a producción |
| Red | No hay | VPC de 2 zonas; ALB y tareas en subredes públicas con IP pública; RDS en privadas; **sin NAT** | Un NAT cuesta ~33 USD al mes por zona, más que todas las tareas juntas en el tamaño chico. Los grupos de seguridad cierran las tareas: solo el ALB (o el panel, para la analítica) entra |
| Región | `us-east1` | **`us-east-1`** | Misma región que el proyecto de Supabase Auth (menos latencia en el hook) y los precios más bajos. `mx-central-1` queda para el disparador 7 |

### Alternativas descartadas
1. **EKS (Kubernetes).** 73 USD al mes solo por el plano de control, antes de cualquier nodo, y un sistema más que aprender y actualizar cada pocos meses. Para tres servicios sin estado es mucho; vale la pena con decenas de servicios o un equipo de plataforma.
2. **App Runner.** Era lo más parecido a Cloud Run, pero cerró a clientes nuevos (ver arriba).
3. **ECS en EC2.** Más barato a gran escala, pero vuelve el sistema operativo que parchar que el ADR 0081 quiso evitar.
4. **Lambda.** El núcleo es Spring Boot con arranque de varios segundos y tareas `@Scheduled`; habría que reescribirlo.
5. **Aurora Serverless v2.** Escala sola, pero su mínimo de 0.5 ACU cuesta ~44 USD al mes sin uso; RDS chico cuesta ~14.
6. **ECS Express Mode.** Lo recomienda AWS para quien sale de App Runner y crea ALB y servicio de una vez. Se prefiere declarar el servicio clásico: es el que conocen las vacantes y el que deja ver cada pieza en Terraform.

## Costo estimado en tres tamaños (USD al mes, `us-east-1`, precios de lista)
Estimaciones para planear, no una cotización: el dueño las confirma con la calculadora de AWS antes de moverse (paso 1 de la guía). No incluyen impuestos ni el plan de Supabase.

| Concepto | Chico (≤ 40 negocios) | Mediano (40–150) | Grande (150–500) |
| --- | --- | --- | --- |
| Núcleo en Fargate | 1 × 0.5 vCPU / 1 GB ≈ 18 | 2 × 1 vCPU / 2 GB ≈ 72 | 4 × 1 vCPU / 2 GB ≈ 144 |
| Panel en Fargate | 1 × 0.25 / 0.5 ≈ 9 | 2 × 0.5 / 1 ≈ 36 | 2 × 1 / 2 ≈ 72 |
| Analítica + reentrenamiento | 1 × 0.25 / 0.5 ≈ 10 | 1 × 0.5 / 1 ≈ 19 | 2 × 1 / 2 ≈ 74 |
| RDS PostgreSQL 17 | t4g.micro, 20 GB, 1 zona ≈ 14 | t4g.medium, 50 GB, 2 zonas ≈ 106 | m7g.large, 200 GB, 2 zonas ≈ 290 |
| ALB (horas + LCU) | ≈ 22 | ≈ 28 | ≈ 45 |
| IPv4 públicas (0.005/h c/u) | 5 ≈ 18 | 7 ≈ 26 | 10 ≈ 37 |
| Secrets Manager (8 secretos) | ≈ 3 | ≈ 3 | ≈ 3 |
| CloudWatch, S3, EFS, ECR | ≈ 5 | ≈ 12 | ≈ 35 |
| **Total** | **≈ 99** | **≈ 302** | **≈ 700** |
| **Por negocio** (al tope del tamaño) | **≈ 2.50** | **≈ 2.00** | **≈ 1.40** |
| Por negocio (al inicio del tamaño) | ≈ 10 con 10 negocios | ≈ 7.50 con 40 | ≈ 4.70 con 150 |

Un Savings Plan de cómputo a un año baja Fargate ~20 % y una instancia reservada de RDS ~30 %; se toman hasta que el tamaño se estabilice tres meses.

### Cómo se mide el costo por negocio
1. Todo recurso lleva las etiquetas `Project`, `Environment` y `ManagedBy` (`default_tags`); se activan como etiquetas de asignación de costos en Billing.
2. Cost Explorer agrupa el gasto del mes por `Project = pos-saas` y lo divide entre los negocios con al menos una venta sincronizada ese mes (una consulta de solo lectura con el rol `pos_analytics`).
3. Para repartir por uso real, las peticiones por `tenant_id` salen de los logs del núcleo en CloudWatch Logs Insights. Mientras todos los negocios paguen el mismo plan, el promedio basta.

## Supabase Auth: se queda fuera de AWS
**Opciones:**
1. **Mantener Supabase Auth y cambiar el hook a HTTP (elegida).** Las cuentas, contraseñas y factores TOTP no se mueven; el panel y el núcleo no cambian su forma de iniciar sesión ni de validar tokens (ES256, JWKS, `iss` exacto). Lo único que se rompe al mover la base es el hook del token, que hoy es una función de PostgreSQL **dentro de Supabase** que lee `auth_identity` y `app_user` (ADR 0118). Con la base en RDS, esa función ya no ve las tablas. La salida es el hook HTTP: Supabase llama a `POST /internal/auth/token-hook` del núcleo, firmado con Standard Webhooks; el núcleo verifica la firma, lee las dos tablas en RDS y devuelve los mismos claims con la misma regla de fallar cerrado. Costo: Supabase Free (50,000 usuarios activos al mes) o Pro si hace falta sin pausas.
2. **Amazon Cognito.** Todo en AWS, pero Cognito **no importa hashes bcrypt ni secretos TOTP**: cada persona tendría que restablecer su contraseña y dar de alta su segundo factor otra vez (o un Lambda de migración que pida la contraseña en el primer inicio). Además habría que reescribir el login del panel, las invitaciones (AUTH-05) y la validación del núcleo. Mucho riesgo por nada que el negocio necesite.
3. **GoTrue (`supabase/auth`) en ECS contra RDS.** Es la misma imagen que ya corre en Compose y en el simulacro, así que el esquema `auth` se movería con el respaldo y el hook de PostgreSQL seguiría igual. A cambio hay que operar correo, límites de peticiones, rotación de llaves ES256 y actualizaciones de seguridad de un servicio de identidad. Queda como plan B si Supabase sube precios o desaparece.

**Por qué la 1:** es el cambio más chico (un endpoint del núcleo y un ajuste en `supabase_auth.tf`), no toca a ninguna persona, y deja la puerta abierta a la 3 sin rehacer nada.

## Prerrequisitos antes del corte (tareas de código, no del dueño)
- **P1 · Dominio propio del núcleo.** La caja guarda la dirección del núcleo al conectarse (ADR 0117; `apps/pos/src/shared/cloud-link.ts`) y hoy es `*.run.app`. Una redirección no sirve: `fetch` quita el encabezado `Authorization` al cambiar de origen, así que la credencial `Device` no viaja. Por eso, **semanas antes** del corte, el núcleo de Cloud Run se publica en `api.<dominio>` (mapeo de dominio de Cloud Run o un proxy de Cloudflare) y cada caja se reconecta una sola vez con un código nuevo (F1 → F10). Desde ahí el corte es un cambio de DNS y la caja no se entera. Si no se hizo, el corte obliga a reconectar cada caja con un código nuevo; la caja sigue vendiendo y sube lo pendiente al reconectarse.
- **P2 · Hook HTTP del token** en el núcleo (opción 1 de arriba), con pruebas contra la imagen real de `supabase/auth`, encendido primero en Cloud Run para que el corte no cambie dos cosas a la vez.
- **P3 · Fotos en S3:** un `RepairPhotoStore` de S3 junto al de Supabase Storage, elegido por `CORE_REPAIR_PHOTOS_S3_BUCKET`. Mientras no exista, las fotos se quedan en Supabase Storage (el proyecto sigue vivo por Auth) y no bloquean el corte.
- **P4 · Respaldo con dos orígenes:** `backup-to-s3.sh` en la imagen de respaldos: `public` de RDS (`PG*`), cuentas de Supabase (`AUTH_PG*`), el mismo `tar` del formato 2 y subida a S3. Hasta que exista, `backup_task_enabled = false`, el respaldo diario de GitHub sigue respaldando Supabase y RDS tiene sus respaldos automáticos.
- **P5 · Deploy a ECS:** variante del workflow que sube las imágenes a ECR, corre la tarea de migración y actualiza los servicios (`aws ecs update-service`), con la misma prueba de humo y aprobación en `production`.

## Corte y regreso
- **Corte:** congelar escrituras del núcleo de Cloud Run (las cajas guardan sus ventas y reintentan; el ADR 0081 ya lo cuenta), respaldo final con el mismo script, restauración en RDS con `SKIP_AUTH_RESTORE=1`, contraseñas de `pos_app` y `pos_analytics`, Flyway (no aplica nada), hook a HTTP hacia AWS, y el CNAME de `api.` y `panel.` al ALB. Ventana objetivo: 30 minutos (el ensayo mide la restauración; con 500 KB tarda segundos, con 6 GB se estima en 15 a 20 minutos).
- **Regreso (rollback):** mientras no se hayan aceptado escrituras en RDS, es solo regresar el CNAME y el hook a Cloud Run y Supabase, que siguen intactos. Si ya hubo ventas en RDS, se respalda RDS con el mismo script y se restaura en un proyecto de Supabase **nuevo** (la base vieja no se sobreescribe nunca: `restore-backup.sh` exige una base vacía). La caja no pierde nada: conserva sus ventas hasta que el núcleo las confirma, y la recepción es idempotente (ADR 0046). Cloud Run, Supabase y R2 se apagan hasta **30 días** después del corte.

## Decisión
- **Disparadores** de la tabla de arriba; hasta cumplirlos, la producción no cambia.
- **ECS Fargate + un ALB + RDS PostgreSQL 17 + S3 + Secrets Manager + CloudWatch** en `us-east-1`, declarados en `infra/terraform-aws/` (raíz aparte, con su propio estado; módulos `network`, `edge`, `database`, `storage`, `ecs_task` y `ecs_service`).
- **Supabase Auth se queda**, con el hook del token como HTTP (P2). Cognito descartado; GoTrue propio como plan B.
- **Estado remoto en S3** con bloqueo nativo (`use_lockfile`, Terraform 1.10+); `backend.tf.example` lo documenta y nadie lo crea desde una sesión.
- **CI sin credenciales:** el job *Terraform AWS* corre `fmt -check`, `init -backend=false -lockfile=readonly`, `validate` y `tflint --recursive` con el conjunto de reglas de AWS. `plan` y `apply` los corre el dueño con su sesión de AWS (guía, pasos 2 a 6).
- **Ensayo en CI:** `infra/backup/test-aws-rehearsal.sh` (job *AWS cutover rehearsal* en `backup.yml`, diario y en cada PR de migraciones o respaldos) hace el corte de datos con el respaldo real del formato 2 contra un PostgreSQL 17 que imita a RDS: usuario maestro sin `SUPERUSER` ni `BYPASSRLS`, restauración con `SKIP_AUTH_RESTORE=1`, mismas filas, políticas, historial de Flyway y RLS forzada, Flyway sin nada que aplicar, `pos_app` sin ver negocios hasta fijar uno, y ningún esquema `auth` en el destino. Imprime cuánto tardó la restauración.

## Consecuencias
- Pasar a AWS cuesta ~99 USD al mes desde el primer día (contra $0 hoy). Por eso hay disparadores y no fecha.
- El ensayo con un PostgreSQL normal no prueba lo que solo tiene RDS (grupos de parámetros, `rds.force_ssl`, el rol `rds_superuser`). La guía pide un ensayo en el RDS de AWS, todavía vacío, antes del corte, con la misma restauración desde la PC del dueño por un túnel de ECS Exec (`operator_access_enabled`, apagado fuera de esa hora): la llave privada de `age` nunca sale de su equipo.
- Las tareas en subred pública con IP pública cuestan 3.65 USD cada una al mes y dependen de los grupos de seguridad. Con más de ~9 tareas, un NAT o puntos de enlace de VPC empiezan a convenir; se reevalúa en el tamaño mediano.
- Dos nubes durante la transición: GitHub tiene permisos en las dos y hay dos estados de Terraform. Se borra `infra/terraform/` 30 días después del corte, con su propio ADR.
- La alerta de presupuesto ahora tiene un monto (`monthly_budget_usd`), no el «primer centavo» del ADR 0081.
- Se reemplaza esta decisión con un ADR nuevo si cambian los precios o los servicios de AWS; las cifras se revisan antes de moverse.
