# Estado del proyecto

Actualizado el 2026-12-28 desde `docs/plan/progreso.md` y los roadmaps.

Leyenda: ✅ hecha (incluye las «en revisión» del modo automático, ya fusionadas en `main`) · ⚠️ falta · ✖️ cancelada (no cuenta en los totales). Las horas son la estimación del plan.


## Fase 0 · Cimientos del servidor y del catálogo

✅ 26 de 26 tareas hechas

- ✅ **F0-01 · Inicializar repositorio y monorepo** (2 h): el repositorio de GitHub tiene la estructura del monorepo y una licencia AGPL-3.0.
- ✅ **F0-02 · CI base en GitHub Actions** (3 h): cada PR compila y prueba Java, TypeScript y Python.
- ✅ **F0-03 · Escaneo de secretos y dependencias** (2 h): CI bloquea secretos filtrados y avisa de dependencias vulnerables.
- ✅ **F0-04 · Compose: perfil `core`** (4 h): PostgreSQL 16, Keycloak, Redis y Redpanda corren con un solo comando.
- ✅ **F0-05 · Compose: perfil `observability`** (5 h): Prometheus, Loki, Tempo y Grafana muestran datos de prueba.
- ✅ **F0-06 · Compose: perfiles `automation` y `analytics`** (4 h): n8n, un servicio FastAPI mínimo y un proyecto dbt con DuckDB corren en local.
- ✅ **F0-07 · Esqueleto de Spring Boot 4.1** (4 h): el núcleo arranca con módulos verificados y las versiones confirmadas.
- ✅ **F0-08 · Flyway y modelo base** (4 h): existen `tenant`, `branch`, `register` y `app_user` con UUIDv7.
- ✅ **F0-09 · RLS y prueba de aislamiento** (5 h): ningún negocio puede leer filas de otro.
- ✅ **F0-10 · Outbox hacia Redpanda** (5 h): un evento de prueba llega a Redpanda solo si la transacción se confirma.
- ✅ **F0-11 · Observabilidad del núcleo** (4 h): cada petición genera traza, métrica y log con `tenant_id`, y los errores llegan a Sentry.
- ✅ **F0-12 · Bitácora de auditoría** (3 h) _(En revisión)_: cada cambio sensible queda registrado sin poder editarse.
- ✅ **F0-13 · Keycloak y login con OIDC** (5 h) _(En revisión)_: el núcleo valida tokens con `tenant_id` como claim.
- ✅ **F0-14 · Roles y autorización** (4 h) _(En revisión)_: dueño, cajero, almacenista y técnico tienen permisos distintos.
- ✅ **F0-15 · Registro de caja y PIN en el servidor** (5 h) _(En revisión)_: una caja se registra una vez y recibe los hashes de PIN.
- ✅ **F0-16 · Productos, códigos y unidades** (6 h) _(En revisión)_: un rollo de 100 m se registra con unidad base metro y varios códigos.
- ✅ **F0-17 · Precios, impuestos y claves SAT** (5 h) _(En revisión)_: cada producto tiene listas de precio, IVA y claves SAT.
- ✅ **F0-18 · Importación de catálogo** (6 h) _(En revisión)_: un CSV entra con reporte de errores por fila, incluyendo la plantilla de Eleventa.
- ✅ **F0-19 · Cambio masivo de precios** (3 h) _(En revisión)_: el dueño sube 5% a una marca con vista previa.
- ✅ **F0-20 · Panel Next.js con login** (5 h) _(En revisión)_: el dueño entra al panel por Keycloak.
- ✅ **F0-21 · Pantallas de catálogo** (6 h) _(En revisión)_: el dueño crea, busca, edita e importa productos.
- ✅ **F0-22 · Etiquetas en PDF** (3 h) _(En revisión)_: el dueño imprime etiquetas desde cualquier impresora.
- ✅ **F0-23 · Contratos y casos compartidos** (4 h): `packages/contracts` contiene esquemas y casos de cálculo en JSON.
- ✅ **F0-24 · Servidor con Terraform** (5 h) _(En producción desde el 2026-12-14)_: existe un servidor reproducible dentro del presupuesto decidido.
- ✅ **F0-25 · Despliegue automático y respaldos** (5 h) _(En producción desde el 2026-12-14)_: un merge a `main` que toque el núcleo despliega en producción después de tu aprobación, con HTTPS y respaldo diario cifrado.
- ✅ **F0-26 · El rol en `GET /me`** (1 h) _(En revisión)_: el panel decide por el rol que guarda el núcleo, no por roles del realm que nadie mantiene.

## Producción y despliegue

Lo que ya corre en la nube desde el 2026-12-14 (`docs/despliegue-en-la-nube.md`, pasos 1 a 12), a $0 al mes:

- ✅ **Núcleo** en Cloud Run (`pos-core`, `us-east1`): `/actuator/health` responde `UP`; sin sesión responde 401, como debe.
- ✅ **Base de datos** en Supabase Free: RLS activo y `pos_app` con su contraseña. En producción corre hasta la V53 (Deploy de `e60bc5a` del 2026-12-26); `main` llega a la V66 (V56 alta y planes, V57 catálogo público, V58 API y webhooks, V59 mesas y receta médica, V61 pedidos web con apartado, V62 fotos de recepción, V65 borrado de fotos con el cliente, V66 pedido web pagado a venta esperan tu aprobación del Deploy).
- ✅ **Despliegue automático** (`Deploy`): con tu aprobación en el entorno `production`; el primero salió verde con `e9e0b00`.
- ✅ **Respaldo diario** (`Backups`, 03:17): `pg_dump` cifrado con tu llave post-cuántica y subido a R2; el primero es `daily/pos-saas-2026-12-14T210828-0600.dump.age`.
- ✅ **Monitoreo** (`Uptime`, cada hora) y **alerta de presupuesto** en la cuenta de facturación.

Pendiente de operación (tú, sin código):

- ⚠️ **Urgente: cerrar el Data API de Supabase** (SEC-01, [ADR 0129](../adr/0129-esquema-public-cerrado-al-data-api-de-supabase.md)): Supabase avisó el 2026-12-20 de `rls_disabled_in_public`. El código ya está (migración V36 y Terraform); falta que apagues **Enable Data API** en el tablero, apruebes el Deploy con V36, corras `terraform apply` y confirmes en Advisors → Security Advisor que el aviso ya no sale (paso 21 de `docs/despliegue-en-la-nube.md`).
- ✅ **Simulacro de restauración** (paso 13): aprobado el 2026-12-19 con el respaldo real (52 tablas, 51 políticas, 30 migraciones). El siguiente toca en marzo de 2027.
- ⚠️ **Borrar los tokens de Terraform** (`terraform` en Cloudflare R2 y el *legacy* de Supabase): se crean de nuevo cuando vuelvas a cambiar la infraestructura.
- ✅ **Deploy del núcleo con V43 a V53** (2026-12-26). Los Deploy #47 y #48 fallaron porque la V50 llegó después de la V51; se renombró a V53 y el Deploy de `e60bc5a` pasó. Los Deploy del panel y de analítica dependen de los pasos 22 y 23.
- ⚠️ **Caja 0.2.49 en la tienda** (`apps/pos/dist/Caja Setup 0.2.49.exe`): aprobar antes el Deploy del núcleo con V56 a V66 e instalarla en todas las cajas, abrirla una sola vez (ADR 0108) y recorrer las listas de pruebas de `progreso.md` (E1-83 a E1-85, F2-17 a F2-25, F4-12, «Probar promociones en la tienda», F4-09, F4-16 a F4-20, F5-08, «Probar la revisión de descuentos y los resultados», F4-05/F4-06, F4-13/F4-14, F3-15, la lista de contabilidad con la contadora, F4-01 a F4-03, F3-01/F3-02, F4-10/F4-11, F4-19/F4-21, F2-18 y «Probar 'hoy' por el día del negocio en la caja»). No crees promociones ni marques productos con lote o serie hasta que todas las cajas la tengan.
- ⚠️ **Panel en la nube** (paso 22): Turnstile, dos `terraform apply`, secretos con `gcloud`, **Deploy web** y vincular al primer dueño. Enciende el panel, `/factura` y `/reparacion`.
- ⚠️ **Analítica en la nube** (paso 23, después del 19 y del 22): `analytics_api_enabled = true`, `apply`, variables de GitHub y **Deploy analytics**. Enciende «Salud del modelo» y «Combos».
- ⚠️ **Revisión con el contador** de la factura global (E1-32) y los motivos de cancelación (E1-33).

Falta para que la nube sirva a la tienda (por planear como tareas):

- ✅ **E1-82 · Conectar la caja con el núcleo** (6 h) _(En revisión, ADR 0117)_: el dueño corre un comando desde su PC (paso 14 de `docs/despliegue-en-la-nube.md`) que crea el negocio, la sucursal y la caja si faltan y da un QR con una clave corta de un solo uso (15 min); en la caja, F1 → F10 «Conectar a la nube» la acepta escaneada o tecleada, guarda la credencial cifrada con `safeStorage` y empieza a sincronizar sin variables de entorno. Falta correrlo en producción y conectar la PC de la tienda.
- ⚠️ **Inicio de sesión en producción** (ADR 0115, Supabase Auth en el mismo proyecto, $0): sin él nadie inicia sesión en el núcleo, así que el panel, el catálogo web y la facturación desde el panel (E1-30 a E1-33) solo corren en local. Tareas, en orden:
  - ✅ **AUTH-01 · Supabase Auth con Terraform** (3 h) _(En revisión, ADR 0118)_: `supabase_auth.tf` con registro público apagado, correo confirmado, contraseñas de 12+ con símbolos, TOTP, token de 10 min y redirecciones permitidas; la llave ES256 con `scripts/Enable-SupabaseEs256Key.ps1`. Falta que el dueño corra el paso 15 de `docs/despliegue-en-la-nube.md`. El SMTP de Resend espera el dominio verificado y Turnstile espera al panel (AUTH-04).
  - ✅ **AUTH-02 · Tabla puente y hook del token** (4 h) _(En revisión, ADR 0118)_: migración V32 con `auth_identity` (RLS más lectura solo para `supabase_auth_admin`), `custom_access_token_hook` que pone `tenant_id` y `user_role` y niega el token a una cuenta sin vínculo o inactiva, y `keycloak_subject` → `idp_subject`; Terraform enciende el hook. Falta que el dueño apruebe el Deploy y corra el paso 16. La prueba con `supabase/auth` real pasa a AUTH-06.
  - ✅ **AUTH-03 · El núcleo valida tokens de Supabase** (5 h) _(En revisión, ADR 0118)_: `core.auth.provider` elige un solo emisor por despliegue (`keycloak` en local y CI, `supabase` en producción); ES256 por JWKS, `iss` exacto, audiencia y `role` `authenticated`, `exp` obligatorio con 30 s de tolerancia y `aal2` para el dueño (403 `mfa_required`, en la bitácora). Falta que el dueño apruebe el Deploy y corra el paso 17. Keycloak sigue en las pruebas hasta AUTH-06, y los eventos de login pasan a AUTH-04.
  - ✅ **AUTH-04 · Login del panel con Supabase** (8 h) _(Fusionado en `c8d4bc8`, ADR 0122)_: `PANEL_AUTH_PROVIDER` igual que el núcleo; inicio de sesión, TOTP (obligatorio para el dueño), restablecimiento con enlace que se canjea tras un clic y cierre con revocación, todo desde el servidor del panel; tokens en la cookie sellada; IP real en `Sb-Forwarded-For` con una llave secreta propia del panel; límites de 12 h y 1 h. Falta el paso 18 de `docs/despliegue-en-la-nube.md`; las variables del panel van con F0-20. Pendiente: eventos de login en la bitácora del núcleo (el widget de Turnstile se enciende en el paso 22).
  - ✅ **AUTH-05 · Invitaciones y contraseñas seguras** (4 h) _(En revisión, ADR 0122)_: pantalla Personas solo del dueño; el núcleo invita y da de baja con la llave secreta de Supabase (negocio del token, `Idempotency-Key` como id, vínculo `auth_identity` y bitácora); toda contraseña nueva se revisa contra Pwned Passwords con k-anonimato (falla abierta); primer dueño con `infra/supabase/link-first-owner.sql` (paso 20).
  - ✅ **AUTH-06 · Local y CI sin Keycloak** (3 h) _(Fusionado en `6527d2d`, ADR 0125)_: `supabase/auth` v2.200.0 y Mailpit en el perfil `core`, configurados como `supabase_auth.tf` (invitación, TOTP, ES256 real y el hook); el núcleo usa `supabase` por omisión y sus pruebas inician sesión con GoTrue real (el dueño con TOTP). CI revisa el JWKS, el registro cerrado, la invitación en Mailpit y que sin hook no hay token. Acceso local con `scripts/create-local-login.sh`. Keycloak sigue en Compose hasta AUTH-08, porque el panel lo usa hasta AUTH-04.
  - ✅ **AUTH-07 · Respaldo y recuperación** (2 h) _(Fusionado en `f3d13fc`, ADR 0125)_: el respaldo diario guarda los datos de `auth.users`, `auth.identities` y `auth.mfa_factors` junto con `public` (formato 2, sigue leyendo el 1); la prueba de ida y vuelta corre `auth migrate` de la imagen real. `export-users.sh` saca quién puede entrar sin secretos, y `scripts/remove-totp-factor.sh` con `docs/recuperar-segundo-factor.md` cubre el factor perdido. Falta que el dueño corra Backups a mano (paso 20 de `docs/despliegue-en-la-nube.md`) para confirmar los permisos de `postgres` sobre `auth` en Supabase.
  - ✅ **AUTH-08 · Retirar Keycloak** (2 h) _(En revisión, ADR 0125)_: sin realm, imagen, base de datos, variables `KEYCLOAK_*`/`PANEL_OIDC_*`/`PANEL_AUTH_PROVIDER` ni rama OIDC en el panel y el núcleo (`CORE_AUTH_PROVIDER` solo acepta `supabase`); `supabase-gateway` (nginx en `localhost:54321`) pone Auth bajo `/auth/v1` como en producción y sirve las plantillas de correo de `supabase_auth.tf`; Playwright con un solo panel e inicio de sesión real con TOTP.
- ✅ **Panel y portal de autofactura en la nube** (F0-20, F2-01) _(En revisión, ADR 0130)_: un servicio de Cloud Run `pos-web` (escala a cero) sirve el panel y `/factura` desde una imagen *standalone* de Next.js en su propio repositorio de Artifact Registry (una imagen; el núcleo también baja a una); secretos de sesión y de Facturapi (modo de prueba) creados vacíos en Secret Manager; dirección `*.run.app` en `site_url` y redirecciones de Supabase; Turnstile en el login; workflow **Deploy web** con la aprobación de `production`. Falta que el dueño haga el paso 22 de `docs/despliegue-en-la-nube.md` (dos `apply`, secretos, primer despliegue, primer dueño y prueba con TOTP).
- ⚠️ **Facturapi con llaves reales** por negocio, después de la revisión del contador. Hasta entonces producción usa la llave de prueba (`core-facturapi-api-key`, paso 22).
- ⚠️ **Dominio propio** (opcional, ADR 0081): Cloud Run ya da HTTPS en `*.run.app`; hace falta para el portal de autofactura y la venta en línea (F3).
- ✅ **30 alertas de Dependabot** en `main` atendidas (2026-12-19): 29 corregidas con `vite` 8.3.8 y `overrides` en `pnpm-workspace.yaml` (`tar` 8.0.2, `node-gyp` 13.2.0, `cross-spawn` 7.1.1, `minimatch` 11.0.10, `semver` 7.8.6, `unzipper` 0.12.5); la de `glob` 7 se descartó porque solo la usan herramientas de empaque y prueba sin el patrón afectado, con aviso en `osv-scanner.toml` hasta 2027-03-19. Electron y las dependencias que viajan en la caja no cambiaron.
- ✅ **PR de Dependabot acumulados** atendidos (2026-12-24): 10 fusionados, #81 cerrado por obsoleto, #53 reemplazado por #199 (jsdom 31) y el *digest* de Python fijado en #194; Spring Boot pasa a 4.2.1 (ADR 0131). 0 alertas abiertas.
- ✅ **Prueba inestable del panel** (`login · a token the core rejects offers to sign in again`) corregida (2026-12-19): Next precargaba en segundo plano las rutas del dashboard que piden rol, y si una precarga llegaba después de que la prueba ponía el núcleo falso en 401, el proxy borraba la cookie de sesión. La prueba ahora bloquea las precargas (`next-router-prefetch`) y espera «Conectado» antes de cambiar el núcleo. En local, con `--repeat-each=30`, fallaba 9 de 30 y ahora pasa 30 de 30.

## Entrega 1 · Reemplazar a Eleventa

✅ 82 de 83 tareas hechas · ⚠️ 1 falta (2 h)

- ✅ **E1-01 · Esqueleto de la caja en Electron** (4 h): la caja abre con React y TypeScript, con la pantalla separada del proceso principal.
- ✅ **E1-02 · SQLite local y migraciones** (4 h): la caja crea y actualiza su base local al arrancar.
- ✅ **E1-03 · Interfaces de hardware y falsos** (3 h): la caja funciona sin hardware usando implementaciones falsas.
- ✅ **E1-04 · Login con PIN en la caja** (4 h): cada persona entra con su PIN, con o sin internet.
- ✅ **E1-05 · Dinero y cantidades** (5 h): TypeScript y Java calculan igual importes por línea.
- ✅ **E1-06 · IVA incluido y totales** (4 h): cada línea guarda subtotal, IVA y total, listos para facturar.
- ✅ **E1-07 · Pantalla de venta** (5 h): escanear o buscar agrega un producto en menos de 100 ms.
- ✅ **E1-08 · Venta por peso y por metro** (4 h): el cajero captura kilos o metros y ve el importe antes de agregar.
- ✅ **E1-09 · Artículo varios y listas de precio** (3 h) _(En revisión (artículo varios; las listas de precio quedan pendientes))_: se vende algo sin alta y se aplica precio de mayoreo con permiso.
- ✅ **E1-10 · Máquina de estados de la venta** (5 h): ninguna venta se pierde si la PC se apaga.
- ✅ **E1-11 · Efectivo, transferencia y pago mixto** (5 h): se cobra con una o varias formas de pago y se calcula el cambio.
- ✅ **E1-12 · Tarjeta tecleada con folio** (2 h): el cajero cobra en la terminal normal y captura el folio.
- ✅ **E1-13 · Ticket ESC/POS** (5 h): se imprime un ticket con folio, IVA y datos del negocio.
- ✅ **E1-14 · Cajón y prueba de hardware** (3 h): el cajón abre solo después de guardar una venta en efectivo.
- ✅ **E1-15 · Devoluciones** (6 h): una devolución con ticket se autoriza y regresa por el mismo medio.
- ✅ **E1-16 · Envío desde la caja** (5 h) _(En revisión)_: la caja sube lotes en orden y reintenta sola.
- ✅ **E1-17 · Recepción en el núcleo** (6 h) _(En revisión)_: el servidor recibe lotes de forma idempotente.
- ✅ **E1-18 · Cambios hacia la caja** (5 h) _(En revisión)_: catálogo, precios y permisos llegan con cursor.
- ✅ **E1-19 · Discrepancias y cuarentena** (4 h) _(En revisión)_: el dueño revisa diferencias sin perder ventas.
- ✅ **E1-20 · Prueba de punta a punta sin internet** (4 h) _(En revisión)_: se demuestra que no se duplican ni pierden ventas.
- ✅ **E1-21 · Sesión de caja** (5 h): se abre con fondo y se registran entradas y salidas.
- ✅ **E1-22 · Aviso de retiro parcial** (2 h): la caja avisa al pasar el límite de efectivo, sin frenar la venta.
- ✅ **E1-23 · Corte con arqueo** (5 h): el corte diario compara lo esperado con lo contado.
- ✅ **E1-24 · Reporte por correo** (3 h) _(En revisión)_: el dueño recibe el corte por correo, aunque se envíe tarde.
- ✅ **E1-25 · Movimientos por venta y devolución** (4 h): cada venta crea movimientos, en caja y en servidor.
- ✅ **E1-26 · Ajustes y mermas** (3 h) _(En revisión)_: el almacenista registra ajustes y mermas con motivo.
- ✅ **E1-27 · Kardex y verificación** (4 h) _(En revisión)_: el kardex coincide siempre con la existencia.
- ✅ **E1-28 · Costo promedio** (4 h) _(En revisión)_: el margen usa un costo promedio correcto, incluso con sincronización tardía.
- ✅ **E1-29 · Saldo inicial desde Eleventa** (4 h): existencias y ventas de Eleventa entran sin duplicar.
- ✅ **E1-30 · Cliente de Facturapi** (4 h) _(En revisión)_: el núcleo crea facturas en modo de prueba, con llave cifrada por negocio.
- ✅ **E1-31 · Factura individual** (6 h) _(En revisión)_: una venta sincronizada se factura y se guardan UUID, XML y PDF.
- ✅ **E1-32 · Factura global** (5 h) _(En revisión)_: las ventas no facturadas de un periodo van a una global.
- ✅ **E1-33 · Cancelación y nota de crédito** (4 h) _(En revisión)_: se cancela una factura o se emite egreso por una devolución.
- ✅ **E1-34 · Reportes básicos** (5 h) _(En revisión)_: el dueño ve ventas, ticket promedio, margen, agotados y productos sin venta.
- ✅ **E1-35 · Respaldo de la caja** (4 h): la base de la caja se copia cada hora a otro dispositivo.
- ✅ **E1-36 · Instalador para Windows** (4 h): tu familia instala y actualiza la caja sin ayuda técnica.
- ✅ **E1-37 · Piloto paralelo** (4 h) _(Hecha en la tienda)_: 1 a 2 semanas registrando en ambos sistemas.
- ✅ **E1-38 · Salida de Eleventa** (4 h) _(Hecha en la tienda)_: la tienda opera solo con este sistema y tiene plan de regreso.
- ✅ **E1-39 · Editar precio de un producto en la caja** (3 h): el dueño cambia el precio de un producto ya dado de alta, sin tocar las ventas hechas ni la que está en curso.
- ✅ **E1-40 · Recepción de cambios de precio en el núcleo** (3 h) _(En revisión)_: el núcleo guarda, audita y anuncia los cambios de precio que hace la caja, aunque todavía no conozca el producto.
- ✅ **E1-41 · Credencial de dispositivo en `/sync/push`** (4 h) _(En revisión)_: solo una caja enrolada puede enviar, y solo sus propios lotes; una caja perdida se da de baja y deja de enviar.
- ✅ **E1-42 · Alta de nuevos productos en la caja** (4 h): el dueño da de alta, desde la venta y sin internet, un producto que no está en el catálogo, con su unidad, precio, impuesto, costo, códigos de barras y existencia inicial.
- ✅ **E1-43 · Panel de modificación de productos** (5 h) _(En revisión)_: el dueño busca un producto y modifica su nombre, códigos, unidad, impuesto, costo y estado, cambia su precio y ajusta su inventario desde una sola pantalla, sin perder el historial.
- ✅ **E1-45 · Tablero de indicadores y más vendidos** (6 h) _(En revisión)_: el dueño ve en la caja, sin internet, cómo va el negocio en un día, una semana, un mes, un año o un rango, contra el periodo anterior, con los más vendidos y lo que no se mueve, y se lo lleva a Excel o PDF.
- ✅ **E1-44 · Pedido al proveedor** (6 h) _(En revisión)_: en la caja el dueño arma un pedido a un proveedor, lo guarda como borrador o lo marca como enviado, y saca un archivo de Excel o de PDF para mandarlo por correo o por WhatsApp, sin internet y sin mover el inventario.
- ✅ **E1-47 · Un solo escritor de Excel** (2 h) _(En revisión)_: el pedido al proveedor y el resumen del negocio salen del mismo módulo de Excel, con los mismos archivos de antes, y la caja deja de tener dos formas de escribir un `.xlsx`.
- ✅ **E1-48 · Rediseño de la caja y herramientas del dueño** (10 h) _(En revisión)_: la caja se ve actual y clara, y el dueño ajusta lo que antes pedía un programador: teclas, ticket e impresora; la cajera cobra un precio distinto solo en esa venta y cancela ventas sin perder rastro.
- ✅ **E1-49 · Bitácora de faltantes y letra del ticket** (4 h) _(En revisión)_: la cajera anota lo que un cliente pidió y no hay, el dueño ve qué se pide más y lo descarga en PDF con gráficas; el ticket se imprime con la fuente y el tamaño de letra elegidos.
- ✅ **E1-50 · Proveedores en el producto, faltantes editables y búsqueda de ventas** (4 h) _(En revisión)_: desde el producto se ven todos sus proveedores y «Pedir más» lo agrega al pedido; los faltantes se corrigen o se eliminan; el ticket lleva el nombre y la moneda elegidos; «Resumen» encuentra una venta por ticket, producto o código.
- ✅ **E1-51 · Listas de precios de proveedores** (4 h) _(En revisión)_: el dueño importa la lista de cada proveedor desde Excel o CSV (también el del catálogo en papel), con columnas recordadas, y la liga a sus productos.
- ✅ **E1-52 · Comparador de proveedores y pedido con PDF** (4 h) _(En revisión)_: el dueño ve qué proveedor da más barato cada producto por unidad, arma un carrito que se vuelve un borrador por proveedor y saca el PDF con el ahorro posible y dos gráficas.
- ✅ **E1-53 · Catálogo de proveedor en papel leído con Claude** (6 h) _(En revisión)_: el dueño fotografía las hojas de un catálogo impreso, revisa en el panel las filas que propone Claude, aprueba cada una y descarga el CSV para la lista de precios del proveedor en la caja.
- ✅ **E1-54 · Fondo de caja al entrar y corte al salir** (4 h) _(En revisión)_: al entrar sin caja abierta se pide el fondo inicial (el dueño puede «Solo administrar» sin cobrar); al cerrar la caja con la sesión abierta pregunta si hacer el corte o salir dejándola abierta, y lo anota en la bitácora.
- ✅ **E1-55 · Exportar el catálogo completo** (4 h) _(En revisión)_: el dueño saca todo su catálogo en PDF, Excel o CSV, con códigos, proveedores, costo, precio, existencia y margen bruto y neto, más los totales y una leyenda.
- ✅ **E1-56 · «Resumen» por grupos y estado de resultados** (6 h) _(En revisión)_: el dueño lee «Resumen» por grupos, anota sus gastos y ve en el estado de resultados si el negocio gana después de la renta y los sueldos, sin contar dos veces lo que pagó de la caja.
- ✅ **E1-57 · Reporte ilustrado del negocio en PDF** (5 h) _(En revisión)_: el dueño guarda en un solo PDF el estado del negocio del periodo, con gráficas y una frase sencilla bajo cada una: ventas, estado de resultados, gastos, caja, inventario, devoluciones y proveedores.
- ✅ **E1-58 · Modificar y eliminar el proveedor de un producto** (3 h) _(En revisión)_: desde el panel del producto, «Modificar» (amarillo) cambia el proveedor, el código y el costo de lista en un paso, y «Eliminar» (rojo) quita al proveedor después de confirmar, sin tocar los pedidos enviados y avisando si está en un borrador.
- ✅ **E1-59 · Preguntar si imprimir el ticket** (3 h) _(En revisión)_: después de cobrar, la caja pregunta «¿Imprimir ticket?» (Enter sí, Esc o N no) con el cambio a la vista; el dueño elige preguntar, imprimir siempre o nunca, y una venta sin ticket se imprime después desde «Reimprimir» o «Ventas».
- ✅ **E1-60 · Capturar las ventas de un día atrasado** (6 h) _(En revisión)_: al entrar se elige el día; con la autorización de un dueño, las ventas que no se alcanzaron a registrar ayer cuentan en ayer, con su propio fondo y corte suplementario, y el ticket lo dice.
- ✅ **E1-61 · Retomar la caja sin corte de un día atrasado** (5 h) _(En revisión)_: si ayer se salió sin corte, al entrar se elige ayer y se retoma esa misma caja con su fondo para agregar lo que faltó y hacer su corte; un día ya cortado ofrece una captura suplementaria que suma al corte sin cambiarlo.
- ✅ **E1-63 · Productos equivalentes entre catálogos** (8 h) _(En revisión)_: la caja propone qué artículos de distintos proveedores son el mismo producto aunque se escriban distinto («HSS» y «alta velocidad»), el dueño aprueba cada grupo y «Comparar precios» los muestra juntos por pieza; el lector de catálogos en papel acepta también PDF de hasta 4 hojas.
- ✅ **E1-62 · Productos dados de baja liberan nombre y códigos** (4 h) _(En revisión)_: al dar de baja, los códigos quedan libres para un producto nuevo y se guardan en un historial; «Dados de baja» (F6 en el panel) lista lo dado de baja con quién, cuándo, precio, costo y existencia, y reactiva sin quitarle el código a nadie.
- ✅ **E1-64 · Vender por importe lo que se pesa o se mide** (3 h) _(En revisión)_: en el diálogo de cantidad, F3 cambia a «Importe $»: la cajera escribe $10 y ve los kilos o metros que alcanzan y lo que se cobra, nunca más de lo pedido; la caja recuerda el modo de cada producto.
- ✅ **E1-65 · Comparador de proveedores con IVA y más gráfico** (5 h) _(En revisión)_: «Comparar precios» muestra cada costo con IVA y, debajo, sin IVA a la tasa de cada producto; arriba dice cuánto se ahorra y qué proveedor es el más barato, cada producto es una gráfica de barras con el más barato en verde, y se filtra por ahorro, proveedor o «solo donde conviene cambiar».
- ✅ **E1-66 · Vincular un producto nuevo con la lista del proveedor** (3 h) _(En revisión)_: al dar de alta un producto cuyo código está en una lista ya importada, la caja pregunta «¿Vincularlo?» con «Sí» y «No»; «Sí» llena el costo con IVA y deja el producto ligado a ese proveedor con su código.
- ✅ **E1-67 · Avisos compactos y menú principal ordenado** (3 h) _(En revisión)_: los avisos son una línea delgada con «ver más» (los críticos no se cierran) y ya no empujan la venta; la barra superior va en una fila con menús Venta, Clientes, Inventario, Caja, Dueño y Salir, cada opción con su tecla, y Clientes, Apartados y Por cobrar ganan `Mayús F5`, `F6` y `F7`.
- ✅ **E1-69 · Ticket del corte de caja con todos sus datos** (4 h) _(En revisión)_: al hacer el corte imprime (o pregunta) un ticket con el conteo billete por billete, el efectivo por origen contra lo contado, ventas brutas y netas con y sin IVA, cancelaciones y cambios de precio, indicadores, costo, utilidad y margen (solo el dueño, salvo permiso) y los más vendidos; vista previa, PDF y reimpresión desde «Cortes anteriores».
- ✅ **E1-68 · «Resumen» resta las ventas canceladas y lista las ventas del día** (5 h) _(En revisión)_: una venta cancelada ya no infla ventas, tickets, más vendidos ni formas de pago en F11, y «Ventas del día» muestra cada ticket del día con su estado, sus acciones y totales por forma de pago que cuadran con el corte.
- ✅ **E1-70 · Revisión del día de pedido y mínimo en F10** (5 h) _(En revisión)_: los días que elige el dueño, la caja ofrece revisar uno por uno lo que está en su mínimo o agotado, «Sí, pedir» lo agrega al borrador del proveedor, y en F10 se pone el mínimo de piezas.
- ✅ **E1-72 · Varias piezas al agregar un producto** (2 h) _(En revisión)_: `12*` antes de escanear o buscar agrega 12 del siguiente producto, y `*` con la caja vacía o `Mayús F3` cambian la cantidad de la línea.
- ✅ **E1-73 · Costos con IVA en «Resumen»** (3 h) _(En revisión)_: en F11 el costo de lo vendido, la utilidad, el costo de «Más vendidos» y el inventario salen con el IVA de cada producto y sin IVA debajo; el margen compara con IVA contra con IVA.
- ✅ **E1-71 · Venta por paquete, caja o bolsa** (8 h) _(En revisión)_: en F10 cada producto puede tener presentaciones con unidades, código y precio propios; al venderlo se elige «Pieza» o el paquete y el inventario baja en piezas.
- ✅ **E1-74 · Mover una venta a otro día** (5 h) _(En revisión)_: en «Ventas» una venta cobrada en el día equivocado se pasa a hoy o a un día de la captura atrasada sin tocar su dinero ni ningún corte, y una venta cancelada dentro de una captura atrasada ya no deja el neto de hoy en negativo.
- ✅ **E1-75 · Venta por kilo o por pieza** (4 h) _(En revisión)_: un producto en kilos, como los clavos, tiene una presentación «Pieza» con su peso (calibrado pesando varias) y su precio; al venderlo se elige kilo o se cuentan piezas, y el inventario baja su peso.
- ✅ **E1-76 · Colocar costo a los productos sin costo** (3 h) _(En revisión)_: desde cada aviso de productos sin costo o desde Inventario → «Productos sin costo» se recorren uno por uno, con costo con y sin IVA y la lista del proveedor como sugerencia, y se guardan igual que en F10.
  - ✅ **E1-76b · «Eliminar» en la revisión** _(Fusionado en `3465abf6`, ADR 0159)_: cada producto sin costo tiene un «Eliminar» rojo que lo da de baja con la misma petición que F10 (PIN del dueño, bitácora, códigos libres, reactivable desde «Dados de baja»); la lista sigue con el siguiente. Falta probarlo en la tienda (paso 5 de E1-76).
- ✅ **E1-79 · Vincular los productos que ya existen con las listas** (5 h) _(En revisión)_: en F10 un código agregado que está en una lista pregunta «¿Vincularlo?», y una revisión (con aviso único al actualizar) vincula los productos que ya existían viendo el costo de hoy contra el de la lista.
- ✅ **E1-78 · Confirmar el conteo y corregir cortes** (6 h) _(En revisión)_: antes de cerrar la caja pregunta si el conteo es correcto y deja volver a contar; el dueño corrige un corte de hasta 7 días o lo anula y lo vuelve a contar, sin perder el original.
- ✅ **E1-77 · Recepción rápida de pedidos con escáner** (6 h) _(En revisión)_: en Inventario → «Recibir mercancía» se escanea lo que llega con o sin pedido, se comparan los costos con y sin IVA y el total contra la factura, se guarda a medias y se termina como una recepción de F2-13; «Recibir todo lo pedido» e importar la factura XML lo hacen más rápido.
- ✅ **E1-81 · Ajustes de la recepción rápida tras la prueba del dueño** (3 h) _(En revisión)_: el costo sin IVA del panel ya no muestra el costo con IVA tecleado en el pedido, cada renglón muestra existencia y precio de venta editable (PIN del dueño para la cajera), y el subtotal y el total de la factura se calculan uno del otro.
- ⚠️ **E1-80 · Aviso por correo de un corte corregido** (2 h): cuando el dueño corrige un corte cuyo reporte ya salió, el correo avisa la corrección con antes y después.
- ✅ **E1-83 · Folio local de los pagos con tarjeta** (4 h) _(En revisión, ADR 0126)_: cada pago con tarjeta recibe un folio de 13 caracteres `PPPP` + `RR` + `NNNNNNN` (`TLAPC10000001`: prefijo del negocio, caja y contador de la caja), sin internet y sin repetirse entre cajas. Sale en la pantalla antes de cobrar (para teclearlo en la terminal), en el ticket y en la venta terminada; el dueño cambia el prefijo en Ajustes → «Folio de tarjeta». Migración local 44, núcleo V35 y `localFolio` opcional en el contrato.
- ✅ **E1-84 · Teclas E, T y S en el cobro** (2 h) _(En revisión, ADR 0127)_: el cobro abre con Efectivo elegido y el total en él (F2 cobra exacto); `E`, `T` y `S` eligen efectivo, tarjeta o transferencia solo con el foco fuera de las cajas, y el método elegido toma lo que dejan los importes tecleados. Reemplazan F5, F6 y F7.
- ✅ **E1-85 · Mismo código de barras para las presentaciones de un producto** (3 h) _(En revisión, ADR 0128)_: en F10 → «Agregar presentación» el código puede ser el del producto o el de otra presentación del mismo producto (clavo por pieza `0002` y su kilo `0002`); entre productos distintos sigue siendo único. Escanearlo pregunta «¿Kilo o pieza?» con solo esas opciones y la base primero (Enter la toma). Migración local 43.

## Entrega 2 · Terminal de tarjeta integrada · Cancelada

✖️ Cancelada el 2026-12-05 ([ADR 0085](../adr/0085-cancelar-la-entrega-2.md)): la tarjeta se sigue tecleando en la terminal con folio (E1-12). Sus 9 tareas (34 h) no cuentan en los totales.

- ✖️ ~~**E2-01 · Spike de la terminal real** (2 h): saber si en modo PDV se puede teclear un cobro y cómo volver a `STANDALONE`.~~ «Cancelada»
- ✖️ ~~**E2-02 · Aplicación y cliente de Mercado Pago** (4 h): el núcleo se autentica y lista la terminal.~~ «Cancelada»
- ✖️ ~~**E2-03 · Crear orden en la terminal** (4 h): el total de la venta aparece en la terminal.~~ «Cancelada»
- ✖️ ~~**E2-04 · Webhook con firma** (4 h): el núcleo recibe resultados verificados y responde rápido.~~ «Cancelada»
- ✖️ ~~**E2-05 · Avisos a la caja y consulta puntual** (5 h): la caja conoce el resultado en tiempo real o con una consulta puntual.~~ «Cancelada»
- ✖️ ~~**E2-06 · Espera, cancelación y sin cobro doble** (5 h): ninguna venta admite otra forma de pago sin un estado final.~~ «Cancelada»
- ✖️ ~~**E2-07 · Reembolsos** (3 h): las devoluciones con tarjeta se reembolsan por API.~~ «Cancelada»
- ✖️ ~~**E2-08 · Conciliación** (4 h): el dueño ve diferencias entre ventas y pagos.~~ «Cancelada»
- ✖️ ~~**E2-09 · Cobro real y piloto** (3 h): la terminal integrada opera en la tienda con riesgo bajo.~~ «Cancelada»

## Fase 2 · Clientes, crédito, compras y reparaciones

✅ 24 de 26 tareas hechas · ⚠️ 2 faltan (10 h)

- ✅ **F2-01 · Portal de autofactura** (6 h) _(En revisión)_: un cliente factura su ticket con el código impreso, el total y sus datos fiscales, sin iniciar sesión.
- ✅ **F2-02 · Autofactura de una venta en global** (3 h) _(En revisión)_: cada negocio elige qué hacer con una venta que ya va en una global; por omisión, solo la tienda la factura.
- ✅ **F2-03 · Complementos de pago** (5 h) _(En revisión)_: una factura a crédito emite complemento al pagarse.
- ✅ **F2-04 · Clientes y aviso de privacidad** (5 h) _(En revisión)_: se guardan datos fiscales con aviso de privacidad y acceso restringido.
- ✅ **F2-05 · Historial del cliente** (2 h) _(En revisión)_: se consultan compras y facturas de un cliente.
- ✅ **F2-06 · Club de maestros** (5 h) _(En revisión)_: un maestro compra con su lista y acumula puntos.
- ✅ **F2-07 · Cotizaciones** (5 h) _(En revisión)_: una cotización vigente se convierte en venta, desde un panel propio que también la imprime, la duplica y la cancela.
- ✅ **F2-08 · Apartados** (5 h) _(En revisión)_: un anticipo reserva mercancía sin moverla del inventario, y el apartado se vuelve venta al entregarse.
- ✅ **F2-09 · Crédito y límite** (6 h) _(En revisión)_: se vende a crédito hasta el límite; pasarlo, o vender con un saldo que puede estar viejo, pide el PIN del dueño.
- ✅ **F2-10 · Abonos y cuentas por cobrar** (4 h) _(En revisión)_: los abonos cuentan en el corte, se ve la antigüedad de saldos y se imprime el estado de cuenta.
- ✅ **F2-11 · Proveedores** (3 h) _(En revisión)_: se registran proveedores con sus costos y sus días de crédito y de entrega, y el núcleo los guarda y los regresa a las cajas.
- ✅ **F2-12 · Órdenes de compra sugeridas** (5 h) _(En revisión)_: productos en el punto de reorden o abajo se agrupan por proveedor y se vuelven borradores de pedido.
- ✅ **F2-13 · Recepción de mercancía** (5 h) _(En revisión)_: una recepción parcial contra el pedido crea movimientos con costo real y señala las diferencias.
- ✅ **F2-14 · Cuentas por pagar** (4 h) _(En revisión)_: cada recepción abre un saldo con IVA que vence según el crédito, con antigüedad, estado de cuenta y pagos en efectivo de la caja o por transferencia.
- ✅ **F2-15 · Comparativo de proveedores** (3 h) _(Cubierta por E1-52)_: se compara el costo de cada proveedor por unidad del producto.
- ✅ **F2-16 · Conteos cíclicos y reorden** (5 h) _(En revisión)_: un conteo ciego por búsqueda, clase A, al azar o lo bajo crea ajustes al aprobarse, y los mínimos y máximos se guardan en bloque.
- ✅ **F2-17 · Orden de reparación y folio** (5 h) _(En revisión)_: un equipo recibido obtiene un folio `TLAP-RC1-00001` sin internet, con comprobante impreso.
- ✅ **F2-18 · Fotos de recepción** (4 h) _(En revisión, ADR 0164)_: la caja toma la foto con la cámara o de un archivo, la vuelve JPEG sin ubicación y la guarda en su carpeta, fuera de SQLite; sube sola al bucket privado de Supabase Storage al haber internet. La base guarda solo los datos de la foto (V62); el dueño y el encargado la ven con enlaces firmados de 5 minutos y la página pública no la muestra. Falta la pantalla de reparaciones del panel.
- ✅ **F2-19 · Estados de reparación** (3 h) _(En revisión)_: solo se permiten transiciones válidas, en la caja y en el núcleo.
- ⚠️ **F2-20 · WhatsApp Cloud API** (6 h): el sistema envía avisos con plantillas aprobadas.
- ⚠️ **F2-21 · Aprobación por WhatsApp** (4 h): el cliente aprueba o rechaza su cotización de reparación.
- ✅ **F2-22 · Refacciones** (3 h) _(En revisión, ADR 0135)_: las piezas usadas descuentan inventario con un movimiento `repair_part` del libro, y las que regresan al anaquel lo reponen.
- ✅ **F2-23 · Entrega, cobro y garantía** (5 h) _(En revisión, ADR 0135)_: al entregar se cobra el total menos el anticipo y se registra la garantía con su último día.
- ✅ **F2-23b · Cobro de la entrega con tarjeta o transferencia** (3 h) _(En revisión, ADR 0138)_: el saldo se cobra con el mismo cobro de la venta (E, T, S), en efectivo, con tarjeta en la terminal aparte y su folio local `TLAP…`, o por transferencia con su referencia; el efectivo sigue funcionando sin internet.
- ✅ **F2-24 · Consulta pública del folio** (3 h) _(En revisión, ADR 0137)_: en `/reparacion` el cliente escribe el folio y su teléfono y ve solo el estado y sus fechas, con reto anti-bots, límites por IP y por folio y la misma respuesta para un folio o un teléfono equivocados.
- ✅ **F2-25 · Reclamo de garantía** (3 h) _(En revisión, ADR 0138)_: se busca la orden por folio, teléfono o nombre y, con la garantía vigente, se abre una orden nueva ligada que se entrega sin cobro; una garantía vencida se rechaza con un mensaje claro y solo el dueño (o su PIN) la abre, auditado.

## Fase 3 · Venta en línea, bot y promociones

✅ 11 de 19 tareas hechas · ⚠️ 8 faltan (40 h)

- ✅ **F3-01 · Catálogo público** (6 h) _(En revisión, ADR 0155)_: cada negocio tiene su tienda en `/tienda/{dirección}`, armada en el servidor, con los productos que el dueño publicó (nombre, foto opcional, precio con IVA, categoría y búsqueda), página de cada producto, título y descripción, Open Graph, URL canónica, JSON-LD `Product` y `Store`, `robots.txt` y `sitemap.xml`. El dueño la enciende o apaga y elige qué se publica en «Tienda en línea» (`storefront.manage`). Sin inicio de sesión y sin carrito todavía.
- ✅ **F3-02 · Existencia web con margen** (3 h) _(En revisión, ADR 0155)_: la tienda dice «Disponible», «Pocas piezas» o «Agotado» con la existencia del libro (sin lo que va en tránsito) menos un margen de la tienda o del producto; nunca muestra el número, el costo ni datos internos.
- ✅ **F3-03 · Carrito y pago** (6 h) _(En revisión, ADR 0162)_: el comprador arma un carrito sin cuenta, elige recoger en tienda o entrega a domicilio (con costo y zona del dueño) y deja el pedido «Esperando pago» con su página para consultarlo. El dueño lo ve en «Pedidos web» y lo puede cancelar. Falta el cobro en línea (F3-05).
- ✅ **F3-04 · Reserva con expiración** (5 h) _(En revisión, ADR 0162)_: cada pedido aparta sus productos (30 minutos por omisión, el dueño lo cambia) sin tocar el inventario; al vencer, una tarea cada minuto los libera una sola vez. Dos compradores nunca se quedan con la misma última pieza.
- ⚠️ **F3-05 · Link de pago** (6 h): un pedido se paga con un link y se confirma por webhook.
- ✅ **F3-06 · Pedido a venta** (4 h) _(En revisión, ADR 0165)_: al pagarse, el pedido se vuelve venta de la caja «Tienda en línea» (folio WEB-000001), con IVA por renglón y pago en línea; sale del inventario de la sucursal principal, suelta sus apartados en la misma transacción y cuenta en los reportes. El panel enlaza el pedido con su venta. Falta que la caja física se entere de la venta web y la póliza contable de la venta web.
- ⚠️ **F3-07 · Entrega y avisos** (4 h): el cliente recibe avisos de entrega o recolección.
- ⚠️ **F3-08 · Bot: consultas** (6 h): el bot del negocio responde precio y existencia.
- ⚠️ **F3-09 · Bot: pedidos** (6 h): el cliente arma un pedido y recibe link de pago por WhatsApp.
- ✅ **F3-10 · Modelo de promociones** (4 h) _(En revisión)_: las reglas se guardan con vigencia, prioridad y acción.
- ✅ **F3-11 · Evaluador en TypeScript** (5 h) _(En revisión)_: la caja evalúa reglas sin internet.
- ✅ **F3-12 · Evaluador en Java** (5 h) _(En revisión)_: el servidor evalúa igual que la caja.
- ✅ **F3-13 · Repartidor de descuentos** (6 h) _(En revisión, ADR 0144)_: 3x2, combos, volumen, descuentos de compra y acumulación en la versión 2 de las reglas; el descuento se reparte entre líneas por residuo mayor en centavos, igual en la caja y en el núcleo.
- ✅ **F3-14 · Promociones en caja** (4 h) _(En revisión, ADR 0144)_: la caja aplica las promociones al cobrar, también sin internet, las muestra en pantalla y en el ticket y guarda regla y revisión en cada línea; el núcleo las revalida y marca para el dueño las ventas con otro descuento, sin rechazarlas. El dueño las revisa en «Ventas con descuento distinto» del panel (ADR 0147).
- ✅ **F3-15 · Cupones** (4 h) _(En revisión, ADR 0153)_: un cupón se valida en línea y se rechaza sin internet si es de un solo uso; uno de varios usos sin límites validado en los últimos 7 días sirve sin internet; cada uso se cuenta una vez por su UUIDv7. El dueño los crea en «Cupones» del panel, y una promoción «Solo con cupón» solo aplica con el cupón que la desbloquea.
- ✅ **F3-16 · Panel de promociones** (5 h) _(En revisión, ADR 0145)_: el dueño crea promociones sin ver JSON.
- ⚠️ **F3-17 · Publicación en redes** (5 h): una promoción aprobada se publica en Facebook e Instagram.
- ⚠️ **F3-18 · Catálogo en Meta** (5 h): el catálogo de WhatsApp e Instagram se sincroniza.
- ⚠️ **F3-19 · Reseñas** (4 h): tras la entrega se solicita una reseña.

## Fase 4 · SaaS multi-negocio y otros giros

✅ 18 de 23 tareas hechas (86 h) · ⚠️ 5 faltan (24 h)

- ✅ **F4-01 · Alta de negocio** (6 h) _(En revisión, ADR 0156)_: en «Crea tu negocio» (`/alta`, desde la página de entrada) una persona da su nombre, correo, nombre del negocio, dirección corta, RFC opcional y giro; el núcleo crea negocio, sucursal principal, dueño y ajustes en una sola transacción idempotente y le manda el correo para crear su contraseña. Al entrar, el dueño registra su app de autenticación. Protegido con reto anti-robots, campo trampa y límites por IP, por correo y en total.
- ✅ **F4-02 · Asistente por giro** (5 h) _(En revisión, ADR 0156)_: en «Giro y ajustes» el dueño elige ferretería, heladería u otro y el negocio arranca con sus unidades, categorías sugeridas, IVA, módulos, atajos de la caja y encabezado del ticket; se puede repetir sin duplicar nada y nunca cambia un margen mínimo ya capturado.
- ✅ **F4-03 · Planes y límites** (5 h) _(En revisión, ADR 0156)_: Gratis, Básico y Pro definen módulos y límites de sucursales, cajas, personas y productos; al pasarse, el panel lo dice con claridad y solo no deja agregar más. Las ventas y la sincronización nunca se detienen, ni sin internet. La tienda familiar queda en un plan Interno sin límites por migración; «Plan» muestra lo que se usa.
- ⚠️ **F4-04 · Cobro de suscripción** (6 h): cada negocio paga su plan mensual.
- ✅ **F4-05 · Sucursales y cajas** (5 h) _(En revisión, ADR 0151)_: el dueño da de alta sucursales en el panel («Sucursales») y cada una agrega sus cajas con su código de alta. Cada caja vende en su sucursal; la existencia, las ventas y los cortes se ven por sucursal y del negocio completo. Los negocios de una sola sucursal siguen igual: la migración crea su sucursal principal.
- ✅ **F4-06 · Traspasos** (4 h) _(En revisión, ADR 0151)_: la caja de la sucursal que envía da de alta el traspaso (Inventario → «Traspasos», con PIN del dueño para un cajero) y la de la que recibe cuenta lo que llegó; la salida y la entrada son movimientos ligados del libro, el estado (en camino, recibido, recibido con diferencias) se calcula y todo funciona sin internet con UUIDv7 e idempotencia. Los lotes y las series viajan con el traspaso y bajan a todas las cajas de la sucursal.
- ✅ **F4-07 · Roles configurables** (5 h) _(En revisión, ADR 0142)_: el dueño crea en «Personas» → «Roles» roles a su medida, como «Cajero de fin de semana». Parte de una copia de Encargado o Cajero, marca los permisos agrupados por módulo y se los da a las personas. Los permisos que solo el dueño puede tener no se pueden dar a nadie más, el último dueño sigue siendo dueño, un rol en uso no se borra y el cambio aplica en la siguiente acción.
- ⚠️ **F4-08 · Credenciales por negocio** (5 h): cada negocio conecta su Mercado Pago y su Facturapi.
- ✅ **F4-09 · Alertas de fraude** (4 h) _(En revisión, ADR 0146)_: cuatro reglas explicables comparan a cada persona con lo normal del negocio (devoluciones, faltantes en el corte, bajadas de precio sin el dueño y movimientos a deshoras); el dueño las ve en «Alertas» con el porqué en español y los registros involucrados, las revisa o descarta, ajusta sus umbrales y las recibe por correo.
- ✅ **F4-10 · API pública** (6 h) _(En revisión, ADR 0157)_: el dueño crea en «Integraciones» llaves que se muestran una sola vez, con permisos de solo lectura (catálogo, existencias, ventas), revocables y con su último uso; otro sistema lee `/api/v1` con la llave, solo de su negocio, con límite de llamadas por minuto y la guía OpenAPI.
- ✅ **F4-11 · Webhooks salientes** (5 h) _(En revisión, ADR 0157)_: el dueño registra direcciones https y elige eventos (venta cobrada, cambio de existencia, producto cambiado); cada aviso va firmado con HMAC-SHA256 y la hora, se reintenta con espera exponencial, queda en la bitácora de entregas y el webhook se apaga solo tras muchas fallas. No se aceptan direcciones privadas.
- ✅ **F4-12 · Importar Excel** (4 h) _(En revisión, ADR 0140)_: un negocio trae su catálogo desde un libro de Excel `.xlsx`: elige la hoja y qué columna es cada dato viendo las primeras filas, y sigue la misma revisión, reporte por fila y carga del CSV. El núcleo rechaza bombas ZIP, macros, vínculos, DTD y `.xls` antiguos, toma el valor guardado de las fórmulas y lee números sin coma flotante, con los ceros de los códigos.
- ✅ **F4-13 · Recetas e ingredientes** (6 h) _(En revisión, ADR 0152)_: en el panel el dueño da a un producto por pieza su receta (harina 0.080 kg, leche 0.150 L) y marca los ingredientes que no se cobran en caja; al vender una crepa de fresa la caja descuenta sus ingredientes del libro de inventario y no la crepa, sin internet, y la devolución regresa la parte proporcional.
- ✅ **F4-14 · Modificadores** (5 h) _(En revisión, ADR 0152)_: grupos de extras con mínimo y máximo («Toppings», hasta 2) y precio por opción en centavos, que pueden gastar ingredientes; la caja abre «Extras de …» (teclas 1–9, Enter, Esc), cobra el extra sobre el precio, lo imprime bajo la línea y lo manda en la venta. Las promociones descuentan solo el producto, nunca el extra.
- ⚠️ **F4-15 · Piloto en la heladería** (4 h): la heladería opera con el SaaS.
- ✅ **F4-16 · Lotes y caducidades** (6 h) _(En revisión, ADR 0148)_: un producto marcado «por lote y caducidad» recibe su lote y caducidad al llegar, la caja vende primero el lote que caduca antes (FEFO) y deja cambiarlo con un clic, nunca toma un lote caducado sin que lo elijan, y la barra de avisos muestra lo que caduca en 30 días para darlo de baja como merma. Funciona sin internet.
- ✅ **F4-17 · Números de serie** (3 h) _(En revisión, ADR 0148)_: un producto «por número de serie» recibe sus series al llegar y pide escanear una por pieza al cobrar; una serie vendida o de otro producto se rechaza, la devolución la regresa y la recepción de reparaciones dice cuándo se compró y se vendió. El núcleo no acepta la misma serie dos veces en la tienda.
- ⚠️ **F4-18 · Caja web** (6 h): un negocio sin hardware vende desde el navegador.
- ✅ **F4-19 · Mesas y comandas** (6 h) _(En revisión, ADR 0158)_: con el módulo «Restaurante» encendido en el panel («Módulos»), el dueño acomoda las mesas de cada sucursal en un mapa de 12 × 8 y crea estaciones de cocina con sus productos. La caja (Ctrl+F3 o Venta → «Mesas») abre la cuenta de una mesa, agrega platillos con sus extras y nota, manda la comanda impresa por estación (sin precios), cancela con motivo y comanda de cancelación, cambia o junta mesas, separa una pieza y cobra toda la cuenta o lo marcado en una venta normal. La cuenta abierta sobrevive a reiniciar la caja y todo funciona sin internet. Apagado, la caja de la tlapalería no cambia. Faltan: reimprimir comanda, dividir en partes iguales, propinas, reservaciones, pantalla de cocina y que dos cajas compartan la misma cuenta.
- ✅ **F4-20 · Restricción de edad** (2 h) _(En revisión, ADR 0148)_: un producto «solo para mayores de 18» pide al cajero confirmar la edad del comprador una vez por venta, sin internet; queda registrado quién confirmó y cuándo.
- ✅ **F4-21 · Farmacia y receta** (4 h) _(En revisión, ADR 0158)_: un producto marcado «Pide receta» o «Pide y retiene receta» hace que la caja pida, antes de cobrar y sin internet, el nombre del médico, su cédula profesional, la fecha y el folio de la receta y si se retuvo (obligatorio en los que la retienen); queda guardado con la línea de la venta y viaja al núcleo. El dueño ve «Ventas con receta» en el panel por periodo y la descarga en CSV.
- ⚠️ **F4-22 · Firma de código** (3 h): el instalador se ejecuta sin advertencias.
- ✅ **F4-23 · Escalar infraestructura** (5 h) _(En revisión, ADR 0168)_: plan probado para pasar a AWS cuando se cumplan sus disparadores (40 negocios, 15 peticiones/s, 6 GB de base, 110 USD al mes o un cliente que pida datos en México): ECS Fargate con un ALB, RDS PostgreSQL 17 con la misma RLS, S3, Secrets Manager y CloudWatch en `infra/terraform-aws/` (CI corre `fmt`, `validate` y `tflint`, sin credenciales); Supabase Auth se queda con el hook del token por HTTP; costo de ~99, ~302 y ~700 USD al mes en tres tamaños (2.50 a 1.40 USD por negocio). El ensayo diario de CI restaura el respaldo real en un PostgreSQL que imita a RDS, sin superusuario, y comprueba filas, Flyway y RLS. Guía: `docs/migrar-a-aws.md`.
  - ⚠️ Paso del dueño, **solo al cumplirse los disparadores**: confirmar el costo en la calculadora de AWS, crear la cuenta con IAM Identity Center y el bucket del estado, `plan`/`apply` de `infra/terraform-aws` y el ensayo en el RDS vacío (pasos 1 a 7 de la guía). Nada de esto se corrió: no hay cuenta de AWS.

## Fase 5 · Analítica, IA y contabilidad

✅ 21 de 21 tareas hechas

- ✅ **F5-01 · Lectura del núcleo** (5 h) _(En revisión)_: la analítica lee las ventas del PostgreSQL del núcleo con un rol de solo lectura y RLS (ADR 0119; Redpanda queda para después).
- ✅ **F5-02 · Modelos dbt** (6 h) _(En revisión)_: existen tablas limpias de ventas por producto, día y negocio.
- ✅ **F5-03 · Lento movimiento** (5 h) _(En revisión)_: se detectan productos sin rotación con inventario alto.
- ✅ **F5-04 · Se compran juntos** (6 h) _(En revisión, ADR 0134)_: se proponen combos de dos productos comprados en el mismo ticket, con soporte, confianza y lift, por negocio y sin azar.
- ✅ **F5-05 · Temporadas** (4 h) _(En revisión, ADR 0139)_: se detectan los productos de temporada de cada negocio con dos años de historial (fuerza, consistencia, pico, semanas de subida) y se fecha la próxima; con menos historial se dice cuántas semanas faltan en vez de adivinar. `GET /seasons` solo del dueño y `pos-analytics seasons`; el pronóstico suma el método `seasonal_average`.
- ✅ **F5-06 · Filtro de margen** (3 h) _(En revisión, ADR 0134)_: ningún combo se muestra bajo el margen mínimo del dueño; cada uno dice hasta cuánto puede bajar, y los que tienen un producto sin costo se excluyen o se marcan, nunca con costo cero.
- ✅ **F5-07 · Explicación con Claude** (5 h) _(En revisión, ADR 0120)_: cada sugerencia (lento, ABC o semana del pronóstico) trae dos o tres frases en español y los lentos un texto de publicación sin precio. Claude Haiku 5.5 solo redacta las cifras ya calculadas; si una cifra no coincide se usa una plantilla. Sin `ANTHROPIC_API_KEY` todo sale de plantillas y cuesta $0.
- ✅ **F5-08 · Aprobación del dueño** (4 h) _(En revisión, ADR 0149)_: en la pestaña «Combos» el dueño aprueba un combo con su precio y vigencia, y el núcleo lo vuelve una regla `bundle_price` solo si respeta su margen mínimo con los costos de hoy (cobrado como en la caja, con IVA por línea); cada regla guarda la sugerencia de la que salió para que F5-09 compare. Un combo descartado se oculta 30, 90 o 180 días.
- ✅ **F5-09 · Medición de resultados** (5 h) _(En revisión, ADR 0143)_: cada versión publicada del pronóstico se califica en las semanas ya cerradas contra el pronóstico ingenuo, con su tendencia; los combos sugeridos un día se miden en los tickets siguientes (se sostuvo, se debilitó, desapareció o faltan tickets); y cada promoción contra los días previos y el resto de la tienda, con su efecto en el margen. Las promociones leen la tabla `sale_line_promotion` de F3-14 (primera regla de cada renglón) y sin ella lo dicen sin adivinar. `GET /outcomes/*` solo del dueño y `pos-outcomes`. Desde el ADR 0147 el núcleo da `sale_line_promotion` al rol de analítica (V46) y el panel muestra los tres resultados en «Análisis» → «Resultados».
- ✅ **F5-10 · Pronóstico de demanda** (6 h) _(En revisión)_: se estima la demanda con su margen de error.
- ✅ **F5-11 · ABC y rotación** (4 h) _(En revisión)_: se clasifican productos por su aporte.
- ✅ **F5-12 · Catálogo de cuentas y pólizas** (6 h) _(En revisión, ADR 0150)_: cada corte genera una póliza con código agrupador del SAT; también los abonos a cuenta, las correcciones de corte, las compras y los pagos a proveedor. Pólizas cuadradas en centavos e inmutables; se corrigen con una reversa.
- ✅ **F5-13 · Balanza y estado de resultados** (6 h) _(En revisión, ADR 0150)_: el sistema emite balanza y estado de resultados de cualquier periodo a partir de las pólizas.
- ✅ **F5-14 · IVA y exportación** (4 h) _(En revisión, ADR 0150)_: el contador recibe el IVA cobrado y acreditable en flujo de efectivo, CSV de pólizas, balanza e IVA, y el XML del SAT (1.3) del catálogo y la balanza.
- ✅ **F5-15 · Evaluación de sugerencias** (3 h) _(En revisión, ADR 0139)_: un conjunto sintético fijo y versionado califica pronóstico, combos y temporadas con `pos-evaluate` y en CI; el reentrenamiento semanal no publica modelos si el código empeora contra la última corrida aceptada.
- ✅ **F5-16 · Costo y existencia inicial en el núcleo** (4 h) _(En revisión, ADR 0121)_: el núcleo guarda los productos que la caja crea y edita, con el costo tecleado y su historial, y la existencia inicial como entrada del libro; la analítica usa ese costo.
- ✅ **F5-17 · Extractor del núcleo a la bodega** (4 h) _(En revisión, ADR 0123)_: un comando copia las tablas del núcleo, negocio por negocio y con `pos_analytics`, a la bodega DuckDB de dbt.
- ✅ **F5-18 · Reentrenamiento semanal** (4 h) _(En revisión, ADR 0124)_: un Cloud Run Job entrena cada semana el pronóstico de cada negocio, gratis, y guarda los modelos en un bucket.
- ✅ **F5-19 · Pantalla «Análisis» del panel** (4 h) _(En revisión)_: el dueño ve en el panel web el pronóstico por producto con buscador, la clasificación ABC por utilidad o venta con su rotación, los productos de lento movimiento con su explicación en español y una tarjeta de salud del modelo (campeón contra método simple, WAPE, semanas de historia y último entrenamiento). Solo el dueño y solo su negocio: el panel llama a la analítica desde su servidor con el token de la sesión.
- ✅ **F5-20 · API de analítica en la nube** (3 h) _(En revisión, ADR 0133)_: servicio privado de Cloud Run `pos-analytics` que escala a cero y solo el panel puede invocar (*ID token* en `X-Serverless-Authorization`); reutiliza la imagen, el secreto y el *bucket* del reentrenamiento; workflow **Deploy analytics**. Falta que el dueño haga el paso 23 de `docs/despliegue-en-la-nube.md`.
- ✅ **F5-21 · Combos y margen mínimo en el panel** (3 h) _(En revisión, ADR 0136)_: el dueño guarda su margen mínimo en el núcleo (auditado, solo él) y ve en «Análisis» → «Combos» los pares que se compran juntos explicados en español, con su precio sin IVA y el precio más bajo que respeta el margen; los que no tienen costo se cuentan y se listan para capturarlo en la caja.

## Seguimientos encontrados (fuera del plan, no cuentan en los totales)

- ✅ **Servicios públicos con sesión** (#249): `RepairStatusLookup`, `EnrollmentService` y `SelfInvoiceService` respondían 500 si quien llamaba tenía sesión de otro negocio; ya usan `TenantContext.callWithout`.
- ✅ **Mesas y farmacia en los planes** (#249, ADR 0160): desde el plan Básico; Gratis no los incluye y el núcleo responde 402 al encenderlos.
- ✅ **Caducidad de lotes por el día del negocio** (#249) y **orden de las líneas de una cuenta de mesa** (#247).
- ✅ **Revisar `SignupService`, `DeviceCredentialService` y `ApiKeys`**: el alta con sesión de otro negocio mandaba el correo aunque el slug estuviera ocupado; ya usa `callWithout`. Los otros dos ya fijaban su negocio y quedan con prueba de guardia.
- ✅ **«Hoy» por la zona del negocio en cuatro pantallas más**: «Reporte del día», la lista de precios, los lotes de la venta y el comparador usan `businessToday()`.
- ⚠️ **«Hoy» por la zona del negocio en cotizaciones y garantías** (2 h): `QuoteEditor`, `RepairsDialog` y `RepairWarrantyClaim` usan `localDay` (fecha de la PC), igual que `quote-book`, `repair-book` y `layaway-book` en el proceso principal; hay que cambiar los dos lados juntos.
- ✅ **Fotos de reparación en el panel** (ADR 0167): «Reparaciones» con lista, detalle y galería; los enlaces se renuevan antes de vencer.
- ✅ **Borrar las fotos al borrar los datos de un cliente** (ADR 0167, V65): el evento `CustomerErased` marca las órdenes y borra los archivos del bucket, con reintento.
- ⚠️ **Borrar el nombre y el teléfono de `repair_order`** (2 h): el panel ya no los muestra tras el borrado, pero siguen en la tabla de solo agregar y la página pública busca con ellos (ADR 0167).
- ⚠️ **Prerrequisitos del paso a AWS** (ADR 0168; solo cuando se cumplan sus disparadores): P1 dominio propio del núcleo y reconectar cada caja (3 h), P2 hook del token por HTTP en el núcleo (4 h), P3 fotos en S3 (3 h), P4 `backup-to-s3.sh` con dos orígenes (2 h) y P5 workflow de despliegue a ECS (4 h).
- ⚠️ **Carpetas de trabajo que pierden su `.git`**: dos sesiones vieron desaparecer su worktree en `.claude/worktrees` a media tarea; no se perdió nada porque ya estaba en GitHub.

## Total

✅ 187 de 207 tareas hechas (812 h de 909 h) · ⚠️ 20 faltan (97 h). Cuentan también las tareas de «Producción y despliegue» (E1-82 y AUTH-01 a AUTH-08). No cuentan las 9 tareas canceladas de la Entrega 2 (34 h).
