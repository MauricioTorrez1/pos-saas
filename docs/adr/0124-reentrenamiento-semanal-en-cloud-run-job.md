# ADR 0124: Reentrenamiento semanal del pronóstico en un Cloud Run Job

Estado: Aceptada · Fecha: 2026-12-21 · Concreta F5-18. Se apoya en los ADR 0081 (núcleo en Cloud Run y nivel gratuito), 0114 (pronóstico por negocio, campeón y retador), 0119 (rol `pos_analytics`) y 0121 (costo y existencia inicial en el núcleo).

## Contexto
El pronóstico de F5-10 se entrena a mano con `pos-forecast train`, un negocio a la vez. Para que las sugerencias de compra sigan la demanda, el modelo tiene que reentrenarse solo cada semana, con las ventas que ya llegan al núcleo, **sin gastar un peso**: producción debe quedarse en $0. Tampoco puede haber contraseñas en texto plano en el estado de Terraform.

## Decisiones

### Un comando para todos los negocios: `pos-forecast retrain`
- Lee la lista de negocios de `--tenants` o de `RETRAIN_TENANTS`, la fuente de `--source` o de `ANALYTICS_SOURCE` (la dirección **sin contraseña**; la contraseña solo sale de `ANALYTICS_DB_PASSWORD`) y la carpeta de artefactos de `ANALYTICS_FORECAST_DIR`.
- Entrena cada negocio con `train_tenant` de F5-10, uno tras otro: cada uno lee solo sus ventas (RLS con `app.tenant_id`), y un negocio sin semanas suficientes queda con sus líneas base y la marca `insufficient_history`.
- **Una línea por negocio**, en JSON con `severity` y `message`, que Cloud Logging lee como entrada estructurada: `forecast tenant=<id> status=trained version=... weeks=N products=P insufficient_history=false smooth=challenger(wape=0.3100) ...`. Un negocio sin ventas sale `no_sales`; uno que falla sale `failed` con el error, **y no detiene a los demás**.
- Termina con código 1 si algún negocio falló, para que la ejecución se vea fallida en la consola, y con 2 si falta configuración.

### Cloud Run Job + Cloud Scheduler
- **Cloud Run Job** `pos-forecast-retrain`: corre y termina, sin servidor encendido. 1 vCPU, 2 GiB, límite de 30 min, un reintento, entorno de ejecución de segunda generación (lo pide el montaje del *bucket*).
- **Misma imagen que el servicio de analítica** (`--target api`, ya trae `pos-forecast`), con `command = ["pos-forecast"]` y `args = ["retrain"]`. Vive en su propio repositorio de Artifact Registry, `pos-analytics`, para que la limpieza del núcleo y la suya no se borren entre sí.
- **Cloud Scheduler** la arranca los domingos a las 03:00 de la Ciudad de México (tienda cerrada) con un `POST` a la API de Cloud Run, firmado con un *token* OAuth de una cuenta de servicio cuyo único permiso es `roles/run.invoker` sobre ese job.
- `retrain_enabled` (falso por omisión) crea el job y el horario; un `check` de Terraform exige imagen y al menos un negocio. Así el primer `apply` solo crea el *bucket*, el secreto vacío y el repositorio, y nada corre hasta que el dueño sube la imagen y la contraseña.

### La contraseña nunca pasa por el estado
- Terraform crea el secreto `analytics-db-password` **sin versión**. El dueño agrega el valor con `gcloud secrets versions add analytics-db-password --data-file=-` (paso 19 de `docs/despliegue-en-la-nube.md`), y el job lo lee como variable de entorno en cada corrida (`version = "latest"`).
- A diferencia de `core-db-password` (que nace de `random_password` y sí pasa por el estado), aquí la contraseña la fija el dueño con `ALTER ROLE` desde F5-01, así que Terraform no necesita conocerla.

### Artefactos en Cloud Storage, montado como carpeta
- *Bucket* `<proyecto>-forecast-artifacts` en `us-east1`, clase Standard, acceso uniforme, acceso público bloqueado y borrado de objetos con más de 180 días (`forecast_artifact_retention_days`).
- El job lo monta en `/artifacts` con Cloud Storage FUSE (`uid=10001`, el usuario `app` de la imagen). El código de F5-10 no cambia: escribe sus versiones y su `metadata.json` igual que en disco. `metadata.json` se escribe en un temporal y se renombra; en FUSE ese renombre es copiar y borrar, no atómico, pero solo un job escribe a la vez y el lector toma la versión que nombra el archivo.
- Elegimos Cloud Storage y no el R2 de los respaldos: está en la misma región que el job (sin salida de red), el montaje no necesita credenciales extra ni código nuevo, y 5 GB gratis sobran.

### Cuentas de servicio con lo mínimo
- `pos-analytics-job`: lee **ese** secreto y escribe en **ese** *bucket* (`roles/storage.objectUser`), nada más.
- `pos-analytics-scheduler`: solo puede arrancar el job.

## Estimación del nivel gratuito

| Servicio | Nivel gratuito | Uso estimado |
|---|---|---|
| Cloud Run (CPU) | 180,000 vCPU-s al mes (compartidos con el núcleo) | 1 vCPU × ~5 min × 4.35 semanas ≈ 1,300 vCPU-s (0.7 %) |
| Cloud Run (memoria) | 360,000 GiB-s al mes (compartidos) | 2 GiB × ~5 min × 4.35 ≈ 2,600 GiB-s (0.7 %) |
| Cloud Scheduler | 3 jobs por cuenta de facturación | 1 |
| Secret Manager | 6 versiones activas, 10,000 accesos al mes | 3 versiones (con las 2 del núcleo); ~5 accesos al mes |
| Cloud Storage (us-east1, Standard) | 5 GB-mes, 5,000 operaciones A y 50,000 B al mes | Unos MB por negocio y semana; cientos de operaciones al mes |
| Artifact Registry | 0.5 GB | Una imagen de analítica de ~210 MB comprimida, más las del núcleo |
| Cloud Logging | 50 GiB al mes | KB por corrida |
| Supabase (salida) | 5 GB al mes | Unos MB por corrida |

Los ~5 minutos son holgados: el entrenamiento de la tienda sintética de las pruebas tarda segundos. Aun con diez negocios y diez veces más tiempo, el job usaría menos del 10 % del nivel gratuito de Cloud Run.

**El riesgo es Artifact Registry.** La imagen de analítica pesa ~210 MB comprimida (medida con `docker save | gzip`) y comparte los 0.5 GB con las del núcleo. Por eso su repositorio guarda **una sola** imagen y borra lo de más de una semana. La guía pide revisar `sizeBytes` de los dos repositorios. Si la suma pasa de 0.5 GB, el excedente cuesta ~$0.10 por GB al mes y la alerta del presupuesto (ADR 0081) avisa con el primer centavo. En ese caso conviene bajar a dos las imágenes del núcleo.

## Alternativas descartadas
1. **GitHub Actions con `schedule`.** También es gratis, pero la contraseña de `pos_analytics` viviría en GitHub, la salida a Supabase saldría de los runners y los artefactos tendrían que subirse a la nube con otra credencial más. Cloud Run ya tiene identidad, secretos y *bucket* en el mismo proyecto.
2. **Un endpoint en el servicio de analítica que llame el *scheduler*.** Obliga a tener el servicio desplegado y un tiempo de respuesta largo en una petición HTTP; un job corre lo que dure y termina.
3. **Guardar la contraseña con `google_secret_manager_secret_version` en Terraform.** Quedaría en texto plano en el estado, justo lo que la tarea prohíbe.
4. **Escribir los artefactos en local y subirlos con la biblioteca de Cloud Storage.** Agrega una dependencia y código de subida; el montaje FUSE deja el código de F5-10 igual.

## Consecuencias
- El primer `apply` crea recursos inertes; el dueño enciende el job con tres variables y corre la primera ejecución a mano (paso 19).
- Un negocio nuevo necesita agregarse a `retrain_tenant_ids`. Leer la lista de negocios del núcleo queda para cuando haya más de unos pocos: `pos_analytics` no ve la tabla de negocios a propósito.
- Una imagen nueva no se despliega sola: el dueño la construye, la sube y cambia `analytics_job_image`. Automatizarlo con el flujo de despliegue queda para F0-20.
