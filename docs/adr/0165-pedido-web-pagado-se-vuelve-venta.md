# ADR 0165: Un pedido web pagado se vuelve venta de la caja «Tienda en línea»

Estado: Aceptada · Fecha: 2026-12-28 · Concreta F3-06. Se apoya en los ADR 0011 (dinero en enteros), 0023 (IVA por renglón), 0036 (outbox), 0151 (sucursales y libro por sucursal) y 0162 (pedidos web con apartado). Lo usarán F3-05 (pago real) y F3-07 (entrega y avisos).

## Contexto
Con F3-03 y F3-04 un pedido pagado (`web_order.status = 'paid'`) sigue apartando su existencia, pero no es venta: no sale del inventario, no aparece en los reportes del dueño ni se puede facturar. Al pagar debe volverse una venta como cualquier otra, con sus renglones, su IVA y su pago, y en la misma transacción soltar sus apartados para que la existencia no se cuente dos veces ni quede libre antes de tiempo. El evento `WebOrderEvent.Paid` puede llegar más de una vez (el outbox lo reenvía cada 30 s mientras su receptor no termine, y otra vez al reiniciar), así que la venta debe guardarse una sola vez.

Lo que ya existe: la existencia de una sucursal se calcula de `sale_line` unida a `register` (ADR 0151); los reportes, la API pública, los webhooks y la factura leen `sale`, `sale_line` y `sale_payment`. Una venta exige `register_id`, folio y `op_id`.

## Opciones
**Dónde se guarda la venta**
1. Una tabla `web_sale` aparte. Habría que enseñar a cada reporte, al libro de existencia, a la API y a la factura a sumarla: un modelo paralelo que se desfasa.
2. `sale` con `register_id` opcional y una columna de canal. Rompe a todo lo que hoy une `sale` con `register` (existencia por sucursal, resumen por sucursal) y a la API pública, que promete un `registerId`.
3. **`sale` de siempre, de una caja de tipo `storefront`** («Tienda en línea», código `WEB`) por negocio, creada con su primera venta web en la sucursal principal. Todo lo que ya cuenta ventas la cuenta sin cambios.

**Qué evita que la caja de la tienda parezca una caja**
1. Filtrar en cada consulta. Fácil de olvidar.
2. **Una columna `register.kind` (`device` | `storefront`) que nunca cambia, y disparadores que impiden que un dispositivo o un código de alta apunten a ella.** Solo dos consultas la excluyen: el conteo del plan y la lista de cajas del panel.

**Cómo se vuelve idempotente**
1. Una tabla de eventos procesados. Otra cosa que mantener.
2. **La venta toma el id del pedido** (`sale.id = sale.op_id = web_order.id`, ya es UUIDv7) **y sus renglones el id del renglón del pedido.** El receptor bloquea la fila del pedido (`FOR UPDATE`), ve si ya tiene venta y, si no, la guarda; una segunda entrega espera al primero y no hace nada. Las ventas web de un negocio toman turno con un *advisory lock*, para no repetir folio ni crear dos cajas de la tienda.

**¿Un estado nuevo para el pedido?**
1. `fulfilled` ahora, con migración del disparador `web_order_guard_change()`.
2. **No por ahora: el pedido sigue `paid` y su venta es la marca de que ya se vendió.** «Listo para recoger», «En camino» y «Entregado» son de F3-07 (entrega y avisos), que extenderá el disparador con sus estados reales. Inventar hoy `fulfilled` obligaría a F3-07 a reinterpretarlo.

## Decisiones
- **Opciones 3, 2, 2 y 2.**
- **Cuándo.** `WebOrderSaleListener` escucha `WebOrderEvent.Paid` después del *commit* del pago, en su propio hilo (`@Async @TransactionalEventListener`), y llama a `WebOrderSales.sell(orderId)` con el negocio fijado. Si falla, el evento queda en el outbox y se reintenta; `sell` devuelve `SOLD`, `ALREADY_SOLD`, `NOT_PAID` o `NOT_FOUND`.
- **Una transacción:** venta (`sale`, `sale_line`, `sale_payment`) más una liberación `fulfilled` por cada apartado del pedido. Los renglones de la venta sacan la existencia del libro de la sucursal principal en el mismo instante en que el apartado deja de contar, así que la existencia web (libro − margen − apartados) no cambia al vender.
- **Dinero.** Cada renglón usa el importe con IVA que se cobró en el pedido y separa base e IVA con `LineTotals.fromTaxIncluded` (la misma regla y redondeo que la caja, ADR 0023), con el factor y la tasa del producto al momento del pago. Totales en centavos; nunca `double`.
- **Pago.** Un solo `sale_payment` con método nuevo `web` («Pago en línea»), el total de la venta y la referencia del proveedor (hasta 200 caracteres). Nunca datos de tarjeta. En la factura su forma de pago es `31` (intermediario de pagos) y en contabilidad va a bancos.
- **El envío no es parte de la venta.** La venta son las mercancías; el costo de entrega se queda en el pedido. Cuando F3-07 trate la entrega, decidirá si el envío se factura como servicio.
- **Folio.** La caja de la tienda numera sus ventas desde 1 (`WEB-000001`). Si el negocio ya usa el código `WEB`, toma `WEB2`, `WEB3`…
- **Día.** La venta cuenta el día del pago en la zona de las cajas (`America/Mexico_City`); no tiene corte de caja porque no movió efectivo.
- **La caja física no recibe las ventas web.** Hoy ninguna venta de otra caja baja a la caja (el feed solo trae catálogo, clientes, promociones, traspasos y lotes), y agregar un tipo nuevo al feed por sucursal detendría a las cajas que no lo conocen. La existencia que muestra la caja es la suya; los reportes del dueño, la existencia por sucursal y el panel ya incluyen la venta web. Avisar a la caja (por ejemplo, un movimiento de salida en el feed con versión mínima de caja) queda pendiente.
- **Panel.** El detalle del pedido trae `sale` (id, código de caja, folio, día y total) y enlaza a `/storefront/pedidos/{id}/venta`, que lee `GET /storefront/orders/{id}/sale` (permiso `storefront.manage`) con el IVA por renglón y el pago.
- **V63** agrega `register.kind`, el índice de una caja de tienda por negocio, los disparadores que la protegen y el método `web`. Sin cambios de contratos: la venta web no viaja por la sincronización.

## Consecuencias
- Reportes, ventas del día, existencia por sucursal, API pública (`GET /sales`), webhook `sale.completed` y factura global cuentan las ventas web sin tocarlos.
- La contabilidad automática de ADR 0150 se arma por corte de caja; la venta web no tiene corte, así que todavía no genera póliza. Queda pendiente una póliza por venta web.
- Productos con lote o serie vendidos en línea salen del libro de existencia, pero no se les asigna lote ni serie todavía.
- El reembolso de un pago tardío (`LATE`) y la devolución de una venta web siguen pendientes (F3-05 y F3-07).
