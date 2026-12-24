# ADR 0130: Panel y portal de autofactura en Cloud Run

Estado: Aceptada · Fecha: 2026-12-24 · Concreta F0-20 (panel en la nube) y la parte de despliegue de F2-01 (portal de autofactura). Se apoya en los ADR 0081 (núcleo en Cloud Run y nivel gratuito), 0083 (despliegue con aprobación manual), 0091 (portal de autofactura), 0115 y 0122 (Supabase Auth y login del panel) y 0124 (reentrenamiento y secretos sin versión).

## Contexto
El panel de Next.js (`apps/web`) ya inicia sesión con Supabase Auth (TOTP para el dueño, cookie sellada, invitaciones), pero solo corre en la PC. Sin él en la nube no se puede invitar al primer dueño (el correo lleva a `/auth/confirm` del panel) ni abrir el portal de autofactura a los clientes. Producción debe seguir en **$0**, sin secretos en el repositorio ni en texto plano en el estado de Terraform.

El portal de autofactura **no es otra app**: es la ruta pública `/factura` del mismo `apps/web` (ADR 0091), fuera del `proxy` que exige sesión. Lee la misma configuración que el panel y llama al núcleo desde el servidor.

## Decisiones

### Una imagen y un servicio para panel y portal
- Un servicio de Cloud Run, `pos-web`, sirve el panel y `/factura`. Dos servicios con la misma imagen no aislarían nada (los dos necesitarían la misma configuración) y duplicarían arranques en frío.
- **Imagen *standalone*** de Next.js (`output: 'standalone'`): solo el servidor y los `node_modules` que de verdad importa, sobre `node:24-alpine` fijado por *digest*, con el usuario sin privilegios `node`. El modo *standalone* se pide con `NEXT_OUTPUT_STANDALONE=1` solo dentro del `Dockerfile`; `next start` sigue igual para desarrollo y Playwright.
- El *layout* raíz declara `dynamic = 'force-dynamic'`: ninguna página se genera al compilar, donde no hay configuración. Así la llave del sitio de Turnstile o la dirección del panel nunca quedan horneadas en HTML estático; todo se lee del entorno de Cloud Run al atender.
- Repositorio propio en Artifact Registry, `pos-web`, que guarda **una sola** imagen y borra lo de más de una semana.

### Escala a cero dentro del nivel gratuito
- `min_instance_count = 0`, `max_instance_count = 2` (`web_max_instances`), 1 vCPU y 512 MiB, `cpu_idle = true` (CPU solo mientras atiende) y *startup CPU boost*. Concurrencia de 80 peticiones por instancia.
- La prueba de arranque es TCP al puerto 8080: un servidor de Node está listo en cuanto escucha, y todas las páginas piden sesión o un formulario, así que no hay una ruta de salud que agregar.

### Dirección: `*.run.app` sin dominio propio
- Terraform calcula la dirección determinista de Cloud Run, `https://pos-web-<número de proyecto>.us-east1.run.app`, **antes** de crear el servicio. Con eso un solo `apply` pone `PANEL_BASE_URL` en el servicio y agrega la dirección a `site_url` y a la lista de redirecciones de Supabase Auth (`supabase_auth.tf`). Si después hay dominio propio (opcional, ADR 0081), `panel_url` lo reemplaza en los dos lados.
- El panel debe abrirse siempre por esa dirección (la salida `web_url`), no por la otra que Cloud Run también da (`...-ue.a.run.app`): la cookie de sesión es de un solo host.

### Configuración y secretos
| Variable del panel | De dónde sale |
|---|---|
| `PANEL_BASE_URL` | La dirección de arriba |
| `PANEL_CORE_API_URL` | `google_cloud_run_v2_service.core.uri` |
| `PANEL_SUPABASE_URL` | `https://<ref>.supabase.co` |
| `PANEL_SUPABASE_PUBLISHABLE_KEY` | `panel_supabase_publishable_key` en `terraform.tfvars` (pública; una validación rechaza un `sb_secret_`) |
| `PANEL_TRUSTED_PROXY_HOPS` | `1`: el frente de Cloud Run agrega la IP del visitante a `X-Forwarded-For` |
| `PANEL_TURNSTILE_SITE_KEY` | `panel_turnstile_site_key` (pública), solo si existe |
| `PANEL_SESSION_SECRET` | Secreto `panel-session-secret` de Secret Manager |
| `PANEL_SUPABASE_SECRET_KEY` | Secreto `panel-supabase-secret-key`, **opcional** (`panel_forward_ip_enabled`) |
| `PANEL_ANALYTICS_API_URL` | `panel_analytics_api_url`, **opcional**. La API de analítica todavía no es un servicio (solo el job de ADR 0124); sin ella «Análisis» (F5-19) y los catálogos en papel dicen que no están configurados |

- **Ningún secreto pasa por el estado.** Terraform crea `panel-session-secret` y `panel-supabase-secret-key` **sin versión**; el dueño agrega el valor con `gcloud secrets versions add ... --data-file=-` desde su terminal (paso 22), como en los pasos 19 y 20. Cloud Run rechaza una revisión cuyo secreto no tiene versión, por eso el servicio solo nace con `web_enabled = true`, después de poner el secreto.
- Cuenta de servicio propia, `pos-web-runtime`: solo lee esos dos secretos. No ve la base de datos ni los secretos del núcleo.

### Facturapi en modo de prueba
- El portal y el panel timbran a través del núcleo, que hasta hoy no tenía llave de Facturapi en producción. Terraform crea el secreto vacío `core-facturapi-api-key` y, con `core_facturapi_enabled = true`, lo pasa al núcleo como `FACTURAPI_API_KEY`.
- **Solo la llave de prueba** (`sk_test_...`) va ahí: las facturas salen sin valor fiscal. La llave real espera la revisión de la contadora; cambiarla es agregar una versión nueva al mismo secreto y desplegar el núcleo.

### Turnstile sí, porque es gratis sin dominio propio
- Cloudflare Turnstile no exige que el sitio pase por Cloudflare ni que el dominio sea tuyo: el widget se crea en el panel de Cloudflare (plan gratuito) con el *hostname* `pos-web-<número>.us-east1.run.app`. El código del panel ya lo sabía mostrar desde AUTH-04.
- `panel_turnstile_site_key` (pública) va al panel; la llave secreta va solo en `TF_VAR_turnstile_secret_key` y Terraform la pone en Supabase. La CAPTCHA de Supabase **solo se enciende si existen las dos**: con solo la secreta, Supabase rechazaría todos los inicios de sesión porque el panel no mandaría *token*.

### Despliegue con la misma aprobación
- Workflow nuevo, **Deploy web**, en vez de alargar **Deploy**: el panel no migra la base, cambia con otro ritmo y no debe esperar (ni hacer esperar) a Maven. Corre al fusionar cambios en `apps/web/**` o `pnpm-lock.yaml`, y a mano.
- Mismo ambiente `production` (la aprobación del dueño), misma cuenta `pos-core-deployer` por Workload Identity Federation, ahora con permiso de escribir en `pos-web` y de desplegar **solo** el servicio `pos-web` además del núcleo.
- Construye, sube, despliega, prueba `/auth/sign-in` y `/factura` (deben dar 200; sin secreto de sesión, `/auth/sign-in` da 500) y, si falla, regresa el tráfico a la revisión anterior.
- El workflow **Infrastructure** construye la imagen en cada PR que toca el panel, revisa que corra como `node`, la arranca con valores desechables, pide las dos páginas y falla si la imagen sin comprimir pasa de 350 MB.

### Una imagen por repositorio, también en el núcleo
- El núcleo guardaba tres imágenes (~170 MB comprimidas cada una): solo él ya pasaba los 0.5 GB gratis con la de analítica. Ahora guarda **una**. Un *rollback* justo después de desplegar sigue encontrando la imagen anterior, porque la limpieza corre más o menos una vez al día; volver a una versión vieja es volver a desplegar su *commit* con **Run workflow**.

## Estimación del nivel gratuito

| Servicio | Nivel gratuito (al mes) | Uso estimado del panel |
|---|---|---|
| Cloud Run (CPU) | 180,000 vCPU-s, compartidos con núcleo y job | 3 personas × 40 min al día de uso real ≈ 2 h de CPU activa al día → ~7,200 vCPU-s al día en el peor caso; con `cpu_idle` solo cuenta el tiempo de petición, en la práctica < 1,000 vCPU-s al día (≈ 30,000 al mes, 17 %) |
| Cloud Run (memoria) | 360,000 GiB-s | La mitad de lo anterior en GiB-s (512 MiB) ≈ 15,000 (4 %) |
| Cloud Run (peticiones) | 2 millones | Unas miles |
| Secret Manager | 6 versiones activas | Con `core-db-url`, `core-db-password`, `core-supabase-secret-key`, `analytics-db-password`, `core-facturapi-api-key` y `panel-session-secret`: **6 de 6**. `panel-supabase-secret-key` sería la séptima (~0.06 USD al mes) |
| Artifact Registry | 0.5 GB | Núcleo ~170 MB + analítica ~210 MB + panel ~60 MB ≈ 440 MB |
| Salida de red | 1 GB en Norteamérica | Páginas de unos cientos de KB |

**Riesgos:** Artifact Registry queda al 88 % y Secret Manager lleno. Rotar un secreto deja por un momento dos versiones activas; hay que desactivar la vieja (paso 22). La alerta del presupuesto (ADR 0081) avisa con el primer centavo.

## Alternativas descartadas
1. **Vercel o Cloudflare Pages.** Gratis para Next.js, pero sacan el panel del proyecto de Google (otra cuenta, otro lugar para los secretos, otra aprobación) y el plan gratuito de Vercel no permite uso comercial.
2. **Dos servicios (panel y portal).** Misma imagen y misma configuración; solo duplicaría arranques en frío y permisos.
3. **`gcloud run deploy --source` (Cloud Build).** Saldría del nivel gratuito de minutos de compilación con más facilidad y dejaría imágenes intermedias; GitHub Actions ya construye gratis.
4. **Poner el secreto de sesión con `random_password` en Terraform.** Quedaría en texto plano en el estado, justo lo que la tarea prohíbe.
5. **Una ruta `/api/health`.** Cambiaría el código del panel y el `proxy`; las dos páginas públicas ya prueban lo mismo.

## Consecuencias
- Dos `apply`: el primero crea el repositorio, los secretos vacíos y los permisos; el segundo, con `web_enabled = true`, el servicio con la imagen de ejemplo de Google, que el primer **Deploy web** reemplaza (paso 22).
- El primer dueño ya se puede invitar desde Supabase y vincular con `infra/supabase/link-first-owner.sql`.
- Pendientes: la API de analítica como servicio de Cloud Run para «Análisis» (F5-19), dominio propio (opcional), la llave real de Facturapi tras la revisión de la contadora y `panel_forward_ip_enabled` cuando haya más personas en el panel.
