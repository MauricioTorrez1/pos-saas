# ADR 0090: La mercancía se recibe contra el pedido enviado, con costo real, y entra al libro de inventario

Estado: Aceptada · Fecha: 2026-12-06 · Concreta F2-13. Se apoya en los ADR 0001 (monolito modular), 0003 (inventario como libro inmutable), 0011 (dinero en enteros), 0049 (costo promedio), 0059 (pedido al proveedor) y 0089 (proveedores y pedidos sugeridos).

## Contexto
Desde E1-44 un pedido enviado es un documento que no mueve existencia: el ADR 0059 dejó la entrada para F2-13. Hasta hoy, lo que llegaba del proveedor se capturaba como un ajuste «Sobrante», sin costo, sin proveedor y sin saber qué faltó. RF-050 pide recibir contra el pedido, de forma total o parcial, con el costo real, y que la existencia y el costo promedio se actualicen. El núcleo ya tenía `stock_receipt` (V9, módulo `inventory`) esperando las compras.

## Decisiones

**Una recepción es un documento de solo agregar, y puede haber varias por pedido.** La migración local 31 crea `purchase_receipt` (folio `REC-0001` por negocio, pedido, proveedor, folio de factura o remisión opcional, subtotal del documento antes de IVA opcional, total, quién recibió y quién autorizó) y `purchase_receipt_line` (renglón del pedido, producto, cantidad que llegó y costo real por unidad antes de IVA). Ninguna de las dos se edita ni se borra (disparadores). Una entrega parcial es una recepción; lo que falta llega en otra contra el mismo pedido. Lo recibido y lo pendiente por renglón se calculan sumando las recepciones, nunca se guardan; el pedido muestra «Enviado», «Recibido en parte» o «Recibido».

**Cada renglón entra al libro como `purchase`, con su costo.** El libro gana el tipo de movimiento `purchase` (se recrea el disparador `stock_movement_has_known_type`), con `source = purchase_receipt_line` y el id del renglón como `source_id`, en la misma transacción que la recepción, su bitácora y su operación. Como el costo promedio ya se calcula de todas las entradas con costo (ADR 0049), se actualiza solo. El costo que el dueño tecleó en el producto no se toca: es suyo, y el margen de E1-39 lo sigue usando; un producto sin costo tecleado toma el de la última recepción.

**Las diferencias se señalan, no se rechazan.** Lo que llegó es lo que está en el anaquel. La caja compara cada renglón con lo que faltaba (llegó de menos o de más), el costo real con el del pedido (sube o baja, en centésimas de por ciento con enteros) y, si se tecleó, el subtotal del documento con la suma de los renglones. Las muestra al guardar y las escribe en la bitácora. El subtotal se compara antes de IVA, porque así se guardan los pedidos y los costos.

**Pantalla.** En un pedido enviado, **F7** «Recibir mercancía» abre la recepción: cada renglón empieza con lo que falta al costo del pedido, el dueño corrige cantidad y costo, deja vacío lo que no llegó, escribe el folio del documento y guarda con **F2**. Un renglón sin costo en el pedido pide el costo real. Solo el dueño, o un cajero con el PIN de un dueño. Funciona sin internet.

**El núcleo la guarda en `purchasing` y la entrada en `inventory`.** El tipo nuevo `purchase_receipt.recorded` lleva la recepción completa con un `lineId` (UUIDv7) por renglón. `PurchaseReceiptRecorder` pide que el pedido exista, que cada renglón sea del pedido con el mismo producto y que el total sea la suma; si no, va a cuarentena. Guarda `purchase_receipt` y `purchase_receipt_line` (Flyway V21, RLS forzada, solo agregar) y registra cada renglón con `InventoryValuation.recordReceipt` (fuente `purchase`, `lineId` como `op_id`), que es la API pública del módulo `inventory`: `purchasing` no toca sus tablas (ADR 0001).

## Alternativas descartadas
- **Recibir sin pedido.** Más flexible, pero pierde la comparación con lo pedido, que es lo que RF-050 pide; un ajuste «Sobrante» sigue existiendo para lo que llega sin pedido.
- **Cerrar el pedido a mano al recibirlo.** Agrega un estado editable a un documento inmutable; el estado se calcula de las recepciones.
- **Comparar el documento con IVA.** Obliga a saber la tasa de cada renglón al recibir y a redondear por renglón como el proveedor; antes de IVA basta para detectar el error.
- **Actualizar el costo tecleado del producto.** Pisaría la decisión del dueño; el costo promedio ya refleja la compra.

## Consecuencias
- F2-14 crea la cuenta por pagar de cada recepción, con vencimiento según los días de crédito del proveedor.
- Recibir de más no se bloquea: el pedido queda «Recibido» y la diferencia queda escrita.
- Una recepción equivocada se corrige con un ajuste de inventario con su motivo, nunca editándola.
