# ADR 0085: Portal público de autofactura con código del ticket, reto de trabajo propio y ventas en global enviadas a la tienda

Estado: Aceptada · Fecha: 2026-12-05 · Concreta F2-01 (RF-057). Usa los ADR 0004, 0035, 0041, 0042, 0050, 0080, 0081 y 0082.

## Contexto
El cliente que compró quiere su factura sin esperar en el mostrador. La página es pública (sin inicio de sesión) y está en internet, así que debe resistir: adivinar tickets de otros, robots que timbren basura, fugas entre negocios y abuso del PAC. El ticket se imprime sin internet, así que lo que lleve impreso no puede depender del núcleo. El contador todavía no confirma el plazo ni qué hacer con una venta que ya está en una global.

## Opciones
**Cómo se identifica el ticket**
1. **Folio + total.** El folio es consecutivo: con el total se adivina en pocos miles de intentos.
2. **Código corto impreso, derivado del id de la venta** (los últimos 60 bits del UUIDv7, aleatorios en la caja, en base 32 de Crockford: 12 caracteres, `XXXX-XXXX-XXXX`) **+ total**. La caja lo calcula sin internet y sin cambiar el contrato de sincronización; el núcleo lo encuentra con una columna generada. 2^60 combinaciones hacen inútil adivinar.
3. **Código aleatorio nuevo que viaja con la venta.** Igual de seguro, pero cambia la sincronización de la caja.

**Cómo se sabe de qué negocio es, sin sesión**
1. **Una política RLS adicional, solo de lectura, en `sale`:** una transacción *sin negocio fijado* ve únicamente las ventas cuyo código puso en `app.self_invoice_code`. Después el núcleo fija el negocio de esa venta y todo sigue con el aislamiento normal.
2. **Función `SECURITY DEFINER`.** Depende de que el rol de migraciones pueda saltarse RLS en Supabase; no está garantizado.
3. **Identificador del negocio en la URL.** Obliga al dueño a configurar y al cliente a teclear más.

**Protección contra robots, sin CAPTCHA de terceros**
1. **Reto de trabajo (proof-of-work) firmado por el núcleo:** el navegador busca un número cuyo `SHA-256(reto:número)` empiece con 16 bits en cero (≈65 000 intentos, un segundo con Web Crypto). Firmado con HMAC, caduca en 5 minutos y sirve una vez. Más un campo trampa oculto.
2. **reCAPTCHA / Turnstile.** Funcionan mejor contra robots avanzados, pero dependen de un tercero que este proyecto no opera y mandan datos del cliente fuera.

**Dónde vive la página**
1. **`/factura` en el panel (`apps/web`)**, excluida del proxy de sesión, con Server Actions que llaman al núcleo desde el servidor. El panel ve la IP del visitante y limita por ella.
2. **Página aparte.** Otro despliegue para lo mismo.

## Decisión
Opción 2 + 1 + 1 + 1.
- **Migración V20:** función `self_invoice_code(uuid)` (IMMUTABLE), columna generada `sale.self_invoice_code` con índice y la política `sale_self_invoice_lookup` (`FOR SELECT`, solo cuando `current_tenant_id()` es nulo). La prueba de cobertura de RLS sigue pasando: la política del negocio sigue siendo la que protege la escritura.
- **Núcleo (`SelfInvoiceService`, `SelfInvoiceController`):** `GET /public/self-invoice/challenge`, `POST /public/self-invoice/lookup`, `POST /public/self-invoice` y `GET /public/self-invoice/files/{pdf|xml}?link=`. Todos `open` en la matriz (ADR 0042) y con `Cache-Control: no-store`. El timbrado pasa por `IndividualInvoiceService`, así que hereda una factura por venta, la recuperación por `external_id` y la bitácora; además registra `invoice.self_invoiced` (canal, sin datos fiscales). Las claves SAT de producto salen del catálogo; la de unidad, de la unidad de la línea.
- **Un ticket se puede autofacturar si:** el código y el total coinciden; la venta no tiene factura viva; es del **mes en curso** (día de negocio, zona de la tienda; RMF 2.7.1.21: el CFDI se emite en el mes de la operación); no tiene devoluciones; y **no está en una global viva** (`pending` o `stamped`). Fuera de eso el portal dice por qué y manda a la tienda; la tienda puede facturarla desde el panel como antes.
- **Idempotencia:** pedir de nuevo con el **mismo RFC** devuelve la misma factura y un enlace nuevo de descarga; con otro RFC contesta 409 `already_invoiced` sin mostrar nada. Un código inexistente y un total equivocado dan la misma respuesta 404.
- **Límites (rate limiting):** en el núcleo, 5 totales equivocados por código por hora (después hasta el correcto da 429) y 30 timbrados por minuto en total; en el panel, por IP del visitante: 30 retos cada 10 minutos, 10 timbrados por hora y 60 descargas cada 10 minutos. En memoria, suficiente para una instancia (ADR 0081).
- **Descarga y correo:** el PDF y el XML se descargan con un enlace firmado (HMAC con negocio, factura y caducidad de 24 h). Si el cliente da correo, Facturapi se la envía (`POST /invoices/{id}/email`); si el envío falla, la factura sigue disponible para descargar.
- **Secreto:** `SELF_INVOICE_SECRET` (≥ 32 caracteres) firma retos y enlaces. Sin él, el núcleo arranca con una llave aleatoria y avisa: los enlaces mueren al reiniciar.
- **Ticket:** el diseño del ticket gana «Dirección para facturar en línea» (`selfInvoiceUrl`). Con ella, cada ticket de venta imprime la dirección, el código y un QR (`GS ( k`, modelo 2) que abre `/factura?codigo=…`. Vacía, no imprime nada.
- **Privacidad:** aviso simplificado en `/factura/aviso-de-privacidad` que el cliente acepta antes de timbrar. El núcleo guarda solo el RFC con la factura (como E1-31); nombre, régimen, CP y correo van al PAC y no se guardan.
- **Clientes con datos fiscales (F2-04):** el portal **nunca** rellena datos a partir de un RFC, porque cualquiera con un RFC ajeno vería nombre y domicilio fiscal. Cuando F2-04 llegue, un timbrado del portal podrá guardar o actualizar el cliente, sin mostrarlo.

## Consecuencias
- **Lo confirma el contador:** el plazo (hoy el mes de la venta) y el tratamiento de una venta ya incluida en una global (hoy: el portal la manda a la tienda; F2-02 lo vuelve configurable por negocio).
- **Lo configura el dueño:** la dirección del portal en el diseño del ticket de cada caja, y revisar el aviso de privacidad con su contador.
- Un robot con mucha CPU puede pagar el reto; el reto solo encarece el abuso. Por eso el código de 60 bits, el total y los límites siguen siendo las defensas principales.
- Si el núcleo corre en varias instancias, los límites en memoria se multiplican por instancia; entonces se mueven a Redis (ya en el stack).
- El QR depende de que la impresora entienda `GS ( k`; las de 80 mm compatibles con Epson lo hacen. Si una no, se deja vacía la dirección y el código no se imprime.
