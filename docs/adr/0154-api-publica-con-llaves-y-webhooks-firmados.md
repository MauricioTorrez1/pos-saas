# ADR 0154: API pública con llaves y webhooks salientes firmados

Estado: Aceptada · Fecha: 2026-12-26 · Concreta F4-10 y F4-11. Se apoya en los ADR 0004 y 0035 (RLS forzada con `app.tenant_id`), 0034 (UUIDv7), 0042 (tabla de endpoints), 0054 (credencial de dispositivo con el negocio dentro), 0081 (núcleo pequeño en Cloud Run) y 0137 (política de lectura sin negocio fijado).

## Contexto
Un negocio quiere conectar sus propios programas: una tienda en línea que lea precios y existencias, una hoja que baje las ventas, un bot que avise cuando entra mercancía. Hoy solo una persona del panel o una caja enrolada pueden hablar con el núcleo. Hace falta (1) una credencial para programas, de solo lectura y con alcance limitado, y (2) que el núcleo avise por su cuenta cuando pasa algo, sin que el programa tenga que preguntar cada minuto. Ambas cosas abren puertas nuevas: una llave filtrada y un webhook apuntado a la red interna (SSRF, *server-side request forgery*) son los riesgos principales. Secret Manager está en su límite gratuito, así que no se agregan secretos.

## Opciones
**Credencial de la API**
1. Tokens de Supabase para una «cuenta de servicio». Exige una persona falsa por programa y no tiene alcances.
2. **Llave propia `posk_<negocio>_<secreto>`**, como la credencial de dispositivo: 256 bits aleatorios, guardada solo como SHA-256, con el negocio dentro para que RLS pueda encontrarla.

**De dónde salen los eventos**
1. Publicar eventos de Java en cada lugar que vende, mueve existencia o cambia un producto. Las ventas entran por la sincronización y hoy no publican nada; sería fácil olvidar un camino.
2. **Disparadores (*triggers*) en la base**: al insertar una venta, una entrada o un ajuste de existencia, o al cambiar un producto, se escribe el evento en la misma transacción (un *outbox* transaccional). Cubre todos los caminos, incluso los futuros.

**Dónde vive el secreto de firma**
1. Texto plano protegido solo por RLS. Un respaldo filtrado permitiría falsificar webhooks.
2. Hash. Imposible: para firmar cada entrega hace falta el secreto.
3. **Cifrado AES-256-GCM en el núcleo**, con una llave dedicada `CORE_WEBHOOK_ENCRYPTION_KEY` si el despliegue la da, o derivada con HKDF-SHA256 de la contraseña de la base que el núcleo ya recibe. No crea secretos nuevos y un volcado de la base no basta para leer los secretos.

## Decisiones
- **Opción 2, 2 y 3.**
- **Llaves (V54, `api_key`):** nombre, prefijo visible (`posk_` + 8 caracteres del secreto), `key_hash`, alcances `catalog:read`, `stock:read`, `sales:read`, quién y cuándo la creó, `last_used_at` (se escribe a lo más una vez por minuto) y revocación. La llave completa solo aparece en la respuesta de su creación. El id lo elige el panel (UUIDv7) y es la llave de idempotencia: repetir la petición responde 200 sin el secreto; el mismo id con otros datos responde 409. Máximo 20 llaves activas. Se audita `api_key.created` y `api_key.revoked`.
- **Autenticación:** `Authorization: ApiKey <llave>`. El filtro busca la llave dentro del negocio que nombra; desconocida, mal formada o revocada responde 401 igual. Una llave abre **solo** las reglas `API_KEY` de la tabla de endpoints y solo con su alcance (si no, 403); el token de una persona no abre `/api/v1`. Cada llave tiene 120 llamadas por minuto (`core.public-api.calls-per-minute`); de más responde 429 con `Retry-After: 60`. El limitador vive en memoria, como el de enrolamiento (ADR 0117): suficiente para una instancia.
- **API v1 de solo lectura:** `GET /api/v1/products`, `/products/{id}`, `/stock`, `/sales`, `/sales/{id}`. Proyecciones propias (no los registros internos), paginación por cursor (`after` = último id, `nextCursor`), dinero en enteros como en todo el sistema. El contrato está en `GET /api/v1/openapi.yaml` (abierto, sin datos), escrito a mano en lugar de generarlo con springdoc, que aún no tiene versión estable para Spring Boot 4; una prueba revisa que describa cada regla `API_KEY`. Un cambio incompatible será `/api/v2`.
- **Webhooks (V54, `webhook_endpoint`, `webhook_event`, `webhook_delivery`):** el dueño registra hasta 10 URLs y elige eventos `sale.completed`, `stock.changed` (ajuste, merma o entrada; una venta ya se avisa como venta) y `product.updated` (alta, cambio de nombre, estado, precio o IVA, baja). El disparador solo escribe si algún endpoint habilitado del negocio quiere ese evento, así un negocio sin webhooks no paga nada. Los datos del evento son ids e importes, nunca datos personales.
- **Firma:** cuerpo `{id, type, createdAt, data}` y cabeceras `Pos-Webhook-Id` (id del evento, para deduplicar), `Pos-Webhook-Event`, `Pos-Webhook-Timestamp` (segundos Unix) y `Pos-Webhook-Signature: v1=<hex HMAC-SHA256(secreto, timestamp + "." + cuerpo)>`. Al firmar el timestamp, el receptor que rechaza marcas de más de 5 minutos rechaza también una entrega capturada y reenviada (*replay*). El secreto `whsec_…` se muestra una vez al crear o al rotar.
- **Entrega:** un despachador cada 15 s busca negocios con entregas vencidas a través de una política de solo lectura sin negocio fijado (`app.webhook_dispatch_scan`, misma idea que V40), fija cada negocio y reclama un lote con `FOR UPDATE SKIP LOCKED`, empujando la siguiente hora como *lease*: si el núcleo muere a medio envío, la entrega se reintenta, y dos instancias nunca mandan la misma a la vez. 2xx es éxito; cualquier otra cosa se reintenta con espera exponencial (30 s, 1 min, 2 min… hasta 6 h) por 8 intentos; después queda `failed`. La programación usa la hora de la base. Entrega «al menos una vez»: el receptor deduplica con `Pos-Webhook-Id`.
- **Auto-desactivado:** 15 intentos fallidos seguidos apagan el endpoint (`disabled_reason = too_many_failures`, auditado sin actor). Encenderlo de nuevo limpia el contador. Borrar un endpoint (borrado lógico) abandona sus entregas pendientes; la bitácora se queda.
- **SSRF:** solo `https://`, sin usuario ni contraseña ni fragmento, sin `localhost`, `*.internal` ni `metadata`. Todas las direcciones del host deben ser públicas: nada de loopback, privadas, *link-local* (donde vive el servidor de metadatos 169.254.169.254), CGNAT, multicast, sin especificar, ULA IPv6 ni sus formas IPv4 mapeadas. Se revisa al guardar y **otra vez justo antes de cada envío**, así un nombre que después apunta a una IP privada (*DNS rebinding*) queda bloqueado (`blocked_address`). No se siguen redirecciones ni se lee el cuerpo de la respuesta. El riesgo que queda entre la revisión y la conexión es pequeño: en Cloud Run lo único interno es el servidor de metadatos, que además exige una cabecera que el núcleo nunca manda.
- **Panel:** «Integraciones» (`/integrations`), solo del dueño con el permiso nuevo `integration.manage` (de los solo-dueño): llaves (crear con alcances, ver una vez, revocar) y webhooks (alta, eventos, encender/apagar, rotar secreto, bitácora de entregas y «Enviar evento de prueba», que intenta en ese momento y muestra el resultado, incluso a un endpoint apagado).

## Consecuencias
- Rotar la contraseña de la base sin llave dedicada deja ilegibles los secretos: las entregas fallan con `signing_failed` y el dueño debe rotar el secreto de cada webhook. Configurar `CORE_WEBHOOK_ENCRYPTION_KEY` desacopla ambas cosas cuando haya lugar en Secret Manager.
- Cada venta, entrada, ajuste y cambio de producto hace una consulta extra pequeña (`EXISTS` por índice) para saber si alguien la quiere.
- La caja no cambia; una caja vieja sigue vendiendo igual.
- Orden de despliegue: el núcleo con V54 y después el panel. Sin pasos manuales.
