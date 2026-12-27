# ADR 0164: Fotos de recepción en un almacenamiento privado

Estado: Aceptada · Fecha: 2026-12-27 · Concreta F2-18. Se apoya en los ADR 0009 (la caja decide sin internet), 0035 (RLS y el rol `pos_app`), 0054 (credencial de la caja), 0081 (Supabase gratis), 0122 (llave secreta de Supabase), 0132 (órdenes de reparación) y 0137 (página pública del estado de una reparación).

## Contexto
Cuando el taller recibe un equipo conviene fotografiar cómo llega (golpes, pantalla rota, accesorios) para que no haya discusión al entregarlo. Las fotos pesan cientos de KB cada una: dentro de PostgreSQL inflarían los 500 MB del plan gratis, los respaldos diarios y el pull. Además muestran pertenencias del cliente, así que **ninguna puede ser pública**. La caja debe poder tomarlas sin internet.

## Opciones
**Dónde se guardan los archivos**
1. En la base (`bytea`). Simple, pero gasta el espacio más caro y engorda cada respaldo.
2. **Supabase Storage, bucket privado.** 1 GB gratis (unas 5,000 fotos de 200 KB), está en el mismo proyecto que ya pagamos con cero pesos y se usa con la **misma llave secreta** de las invitaciones (`SUPABASE_SECRET_KEY`, ADR 0122): no hay secreto nuevo en Secret Manager.
3. Cloudflare R2 (10 GB gratis, API de S3). Necesita un par de llaves nuevo, es decir, dos secretos más.
4. Cloud Storage de GCP (5 GB gratis). El núcleo firmaría con su cuenta de servicio (IAM `signBlob`), pero agrega permisos de IAM y una dependencia de GCP en el código.

**Cómo sube la caja la foto**
1. La caja pide al núcleo una URL firmada de subida y sube directo al bucket. El núcleo no ve los bytes, así que no puede revisar el tipo real ni quitar metadatos.
2. **La caja manda los bytes al núcleo** (`PUT`, con su credencial de dispositivo) y el núcleo revisa, limpia y guarda. Una foto ya comprimida pesa poco, y Cloud Run aguanta 32 MB por petición.

**Quién ve las fotos**
1. URLs públicas con nombre difícil de adivinar. Cualquiera con el enlace las ve para siempre.
2. **URLs firmadas de 5 minutos** que el núcleo emite solo después de revisar negocio (RLS) y permiso.

## Decisiones
- **Opciones 2, 2 y 2.**
- **Bucket privado por ambiente** (`repair-photos` por omisión, `CORE_REPAIR_PHOTOS_BUCKET` para otro nombre). El núcleo lo crea la primera vez que guarda una foto (`POST /storage/v1/bucket`, `public: false`, límite de 2 MiB y solo `image/jpeg`, `image/png` e `image/webp`), así no hace falta Terraform: el proveedor de Supabase no maneja buckets. `storage.objects` tiene RLS activa y **no le damos ninguna política** a `anon` ni a `authenticated`: solo la llave secreta (el núcleo) lee y escribe. Es el equivalente de la RLS de las tablas.
- **Llave del objeto:** `{tenantId}/{orderId}/{photoId}.{jpg|png|webp}`. El negocio va al principio para que una política futura o una limpieza por negocio sea un prefijo.
- **La base guarda solo metadatos (V62).** `repair_photo`: `tenant_id`, `id` (UUIDv7 que eligió la caja), `order_id`, `register_id`, `object_key`, `content_type`, `size_bytes`, `sha256`, `taken_at`, `taken_by`, `stored_at`. Solo agregar, RLS forzada, `pos_app` sin `UPDATE` ni `DELETE`. Máximo **10 fotos por orden**.
- **Subida idempotente.** `PUT /repairs/{orderId}/photos/{photoId}?takenAt=…&takenBy=…` con el cuerpo de la imagen. La misma foto otra vez (mismo id y mismo SHA-256) responde 200 sin volver a subir; el mismo id con otro contenido responde 409. El objeto se sube con `x-upsert` antes de escribir la fila, así una caída entre los dos pasos se corrige con el reintento sin dejar filas sin archivo.
- **Validación en el núcleo:** el tipo se lee de los primeros bytes (JPEG, PNG o WebP) y debe coincidir con `Content-Type` (si no, 415); más de 2 MiB es 413; vacío es 400. El núcleo **quita los metadatos** que pudieran traer la ubicación: los segmentos APP1–APP15 y COM de un JPEG, los bloques `eXIf`, `tEXt`, `iTXt`, `zTXt` y `tIME` de un PNG y los `EXIF` y `XMP ` de un WebP. El SHA-256 se calcula sobre el archivo ya limpio.
- **Orden aún no sincronizada.** La foto viaja aparte del outbox, así que puede llegar antes que `repair_order.received`. El núcleo responde 404 `repair_order_not_found` y la caja reintenta más tarde. Sin almacenamiento configurado responde 503 y la foto espera en la caja.
- **Lectura:** `GET /repairs/{orderId}/photos` con el permiso nuevo `repair.photo.view` (dueño y encargado) devuelve cada foto con su URL firmada de 5 minutos. El panel todavía no tiene pantalla de reparaciones; el endpoint queda listo para ella.
- **La página pública `/reparacion` no muestra fotos.** Quien conoce el folio y el teléfono no necesariamente es el dueño del equipo, y las fotos pueden mostrar datos de otras personas (una pantalla encendida, una etiqueta con dirección).
- **En la caja (migración local 56).** La foto se toma con la cámara web o se elige un archivo; el navegador la **vuelve a codificar** en JPEG (lado mayor de 1600 px, calidad 0.82), lo que de paso borra todo el EXIF, incluida la ubicación. El archivo se guarda en `userData/repair-photos/{orderId}/{photoId}.jpg`, fuera de SQLite para no inflar la base ni su respaldo antes de migrar; la fila `repair_photo` guarda los mismos metadatos más `uploaded_at` y el último error. Un ciclo aparte, con el mismo transporte y la misma espera exponencial que la sincronización, sube las pendientes; una foto rechazada para siempre (409, 413, 415, 422) queda marcada y deja de intentarse. La caja muestra sus fotos desde el disco, con o sin internet.
- **Local y CI:** el perfil de Compose no trae Storage, así que con `CORE_REPAIR_PHOTOS_STORAGE=memory` el núcleo guarda en memoria (solo desarrollo y pruebas). La prueba del adaptador de Supabase levanta un servidor HTTP falso y revisa las peticiones.

## Consecuencias
- Las fotos no cuestan espacio de la base ni de los respaldos. **El respaldo de la base no incluye las fotos**; el bucket de Supabase gratis no tiene respaldos propios. Si se pierde el bucket, se pierden las fotos, pero no las órdenes. Aceptable para fotos de evidencia; si el taller crece, se copia el bucket a R2.
- Las fotos solo funcionan donde el núcleo tiene `SUPABASE_URL` y `SUPABASE_SECRET_KEY`, es decir, con `core_invitations_enabled = true` en Terraform. Sin ellas la caja guarda las fotos y espera.
- 1 GB gratis alcanza para miles de fotos; el límite de 10 por orden y la compresión en la caja lo protegen.
- Paso del dueño: revisar en el panel de Supabase que el bucket `repair-photos` aparezca como **privado** después de la primera foto (`docs/despliegue-en-la-nube.md`).
- Pendiente: pantalla de reparaciones en el panel con sus fotos, y borrar las fotos de una orden cuando el cliente pida borrar sus datos (hoy el borrado de cliente no toca reparaciones).
