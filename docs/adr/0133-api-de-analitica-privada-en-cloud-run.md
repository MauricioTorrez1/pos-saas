# ADR 0133: API de analítica privada en Cloud Run

Estado: Aceptada · Fecha: 2026-12-24 · Concreta el despliegue de F5-19 (pantalla «Análisis» del panel). Se apoya en los ADR 0042 (la analítica pregunta al núcleo quién es el token), 0081 (Cloud Run y nivel gratuito), 0083 (despliegue con aprobación manual), 0119 (rol de solo lectura `pos_analytics`), 0124 (reentrenamiento semanal en un Cloud Run Job) y 0130 (panel en Cloud Run).

## Contexto
El panel ya está en la nube (ADR 0130), pero «Análisis» y la lectura de catálogos en papel dicen «no está configurado»: la API de FastAPI de `services/analytics` solo existía en Docker Compose. El job semanal del ADR 0124 ya entrena el pronóstico y deja los modelos y `metadata.json` en un *bucket*, con su propia imagen, su repositorio de Artifact Registry y el secreto `analytics-db-password`.

El presupuesto gratuito está justo: Artifact Registry va en ~440 MB de 500 MB (un repositorio por app, una imagen en cada uno) y Secret Manager en 6 de 6 versiones activas gratis. Todos los *endpoints* de datos ya exigen al dueño (`require_owner`, que pregunta `GET /me` al núcleo), pero `/health` y `/docs` son públicos y un servicio abierto invita a que cualquiera gaste instancias y lecturas del *bucket*.

## Decisiones

### Un servicio que reutiliza lo del job
- Un servicio de Cloud Run nuevo, `pos-analytics` (`analytics_api.tf`), creado solo con `analytics_api_enabled = true`.
- **Misma imagen** que el job (objetivo `api` del `Dockerfile`, que ya trae `uvicorn` y la extensión `sqlite` de DuckDB) y **mismo repositorio** `pos-analytics`. Un repositorio aparte costaría ~210 MB más y pasaría de los 500 MB. La primera revisión usa `analytics_job_image`, la imagen que el dueño subió en el paso 19.
- **Mismo secreto** `analytics-db-password` y misma versión: cero versiones activas nuevas. El servicio lee el núcleo con `pos_analytics` por el *pooler* de Supabase, igual que el job (`ANALYTICS_SOURCE`).
- **Mismo *bucket***, montado con Cloud Storage FUSE en `/artifacts` en **solo lectura** (`read_only = true`, `uid=10001`), en el entorno de segunda generación. `ANALYTICS_FORECAST_DIR=/artifacts`.
- `ANALYTICS_CORE_API_URL` es la dirección del núcleo. Sin `ANTHROPIC_API_KEY` las explicaciones salen de plantillas ($0) y la lectura de catálogos en papel responde «falta configurar la llave»: agregarla sería la séptima versión activa de Secret Manager y queda fuera de esta tarea.

### Identidad con el mínimo permiso
- Cuenta propia `pos-analytics-api`: `secretAccessor` solo sobre `analytics-db-password` y `storage.objectViewer` solo sobre el *bucket* (el job tiene `objectUser` porque escribe; la API no).

### Privado: solo el panel lo invoca
- **Sin `allUsers`**. `roles/run.invoker` solo para la cuenta del panel (`pos-web-runtime`) y para el *deployer* (su prueba de humo). Un extraño recibe 403 de Cloud Run antes de que arranque Python, así que no gasta instancias.
- El *ingress* sigue en `INGRESS_TRAFFIC_ALL`: el panel llama por la dirección `run.app`, no desde una VPC, y una VPC con conector costaría dinero. La puerta es IAM.
- **Dos tokens en la misma llamada.** Cloud Run revisa su token en `Authorization` o en `X-Serverless-Authorization`; si usa el segundo, deja pasar `Authorization` intacto. El panel pide un *ID token* (token de identidad firmado por Google, con la dirección del servicio como *audience*) al servidor de metadatos y lo manda en `X-Serverless-Authorization`. El token del dueño sigue en `Authorization` y la analítica lo valida con `GET /me` igual que en local (ADR 0042). Así hay dos candados: «es el panel» (IAM) y «es el dueño de este negocio» (núcleo).
- El panel solo pide el *ID token* con `PANEL_ANALYTICS_CLOUD_RUN_AUTH=true`, que Terraform pone junto con `PANEL_ANALYTICS_API_URL` cuando `analytics_api_enabled` es `true`. En Compose y en las pruebas e2e queda apagado. El token se reutiliza 50 minutos (Google lo firma por una hora). Si el servidor de metadatos no responde, la pantalla dice «no responde», no «solo el dueño».
- `panel_analytics_api_url` queda solo para una API fuera de este proyecto (sin IAM). Un `check` impide usar las dos cosas a la vez.
- La caja (E1-63, `Authorization: Device`) **no** llama a esta API en la nube: necesitaría el secreto `ANALYTICS_REGISTER_TOKEN` (otra versión activa) y pasar el IAM. Sigue con su analítica local.

### Escala a cero dentro del nivel gratuito
- 0 a 1 instancia (`analytics_api_max_instances`, máximo 3), 1 vCPU, 1 GiB (`analytics_api_memory`; Polars, DuckDB y los modelos de un negocio caben), `cpu_idle = true`, *startup CPU boost*, concurrencia 8 y tiempo límite de 180 s (explicar con Claude o leer un catálogo tarda).
- Prueba de arranque HTTP a `/health` en el puerto 8000, que no toca la base ni el *bucket*.

### Despliegue: workflow **Deploy analytics**
- Igual que **Deploy web**: se dispara con cambios en `services/analytics/**` (o a mano), pide la aprobación del ambiente `production`, construye `--target api`, sube `analytics:<sha>`, despliega solo la imagen y regresa el tráfico a la revisión anterior si falla la prueba de humo.
- **Prueba de humo** (`scripts/check-analytics-api.sh`) con un *ID token* del *deployer* (segundo paso de `google-github-actions/auth` con `token_format: id_token`): `/health` responde 200 con el token, `/model-health` responde 401 sin token del dueño (prueba que `ANALYTICS_CORE_API_URL` está puesto; sin él sería 503) y `/health` sin token responde 403 (prueba que el servicio es privado).
- **El job se mueve a la misma imagen.** El repositorio guarda una imagen; si el servicio subiera una nueva, la vieja del job se borraría en una semana y el job fallaría. Tras pasar la prueba, el workflow corre `gcloud run jobs update --image` (variable `GCP_ANALYTICS_RETRAIN_JOB`, opcional). Por eso el job de `analytics_retraining.tf` ahora ignora cambios de imagen, como los servicios: `analytics_job_image` solo nombra la primera. Esto cambia el ADR 0124 en ese punto.
- El *deployer* gana: escribir en `pos-analytics`, `run.developer` e `invoker` en este servicio, `run.developer` en el job y actuar como las cuentas de la API y del job. Nada a nivel de proyecto.

## Uso estimado del nivel gratuito
| Recurso | Gratis al mes | Lo que agrega este servicio |
|---|---|---|
| Cloud Run CPU | 180 000 vCPU-s (compartidos con núcleo y panel) | ~300 visitas × (~15 s de arranque en frío + 4 llamadas × ~2 s) ≈ 7 000 vCPU-s (~4 %) |
| Cloud Run memoria | 360 000 GiB-s | ≈ 7 000 GiB-s con 1 GiB (~2 %) |
| Cloud Run peticiones | 2 millones | ~1 500 |
| Artifact Registry | 0.5 GB | 0 en reposo (la misma imagen que el job). Tras cada despliegue la imagen anterior vive hasta una semana: ~0.15 GB de más por unos días, menos de 0.01 USD |
| Secret Manager | 6 versiones activas, 10 000 accesos | 0 versiones; un acceso por arranque de instancia |
| Cloud Storage | 5 GB, 50 000 operaciones clase B | 0 GB nuevos; unas miles de lecturas de `metadata.json` y modelos |

## Alternativas descartadas
- **Servicio público con solo el chequeo del dueño:** más simple (sin *ID token*), pero cualquiera despierta instancias y ve `/docs`. IAM cuesta 70 líneas en el panel.
- ***Ingress* interno con VPC:** el conector o la VPC directa cuestan o complican; IAM basta.
- **Repositorio y secreto propios:** pasaría de 500 MB y de 6 versiones activas.
- **Copiar los modelos a la imagen:** cada reentrenamiento exigiría un despliegue; el *bucket* montado lee lo último.

## Consecuencias
- Con `analytics_api_enabled = true` y un `apply`, el panel recibe la dirección y el permiso; «Análisis» deja de decir «no está configurado».
- Un despliegue de la analítica también cambia la imagen del job semanal; una imagen rota que pase la prueba de humo puede romper el siguiente reentrenamiento (el job reintenta una vez y el pronóstico anterior sigue publicado).
- Tras un regreso a la revisión anterior, despliega el arreglo antes de una semana: la limpieza puede borrar la imagen de esa revisión.
