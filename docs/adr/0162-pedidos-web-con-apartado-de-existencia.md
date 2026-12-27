# ADR 0162: Pedidos web con apartado de existencia que vence

Estado: Aceptada · Fecha: 2026-12-27 · Concreta F3-03 y F3-04. Se apoya en los ADR 0011 (dinero en enteros), 0144 (núcleo primero) y 0155 (tienda pública y existencia web con margen). Lo usarán F3-05 (pago en línea) y F3-06 (pedido pagado → venta).

## Contexto
La tienda pública (ADR 0155) ya muestra productos y si hay existencia, pero el comprador no puede pedir. Ahora necesita armar un carrito sin cuenta, elegir recoger en tienda o entrega a domicilio y dejar el pedido «esperando pago». Mientras espera, sus productos se apartan para que nadie más los compre en línea; si nadie paga a tiempo, el apartado vence y los productos vuelven a la venta. Dos compradores que piden la última pieza al mismo tiempo no pueden quedarse los dos con ella. El cobro todavía no existe (F3-05), así que el pedido termina aquí en «esperando pago».

## Opciones
**Dónde vive el carrito**
1. En el núcleo, con una sesión anónima. Cada clic sería una escritura y una fila sin dueño que limpiar.
2. **En el navegador (`localStorage`, por tienda).** Solo guarda producto, nombre, unidad, precio mostrado y cantidad. El núcleo vuelve a calcular todo al pedir: el precio del carrito es solo para mostrar.

**Cómo se aparta la existencia**
1. Como movimiento del inventario (salida y entrada al vencer). Ensucia el libro con movimientos que no pasaron en la tienda y rompe la existencia de la caja.
2. Un contador «apartado» por producto que se suma y se resta. Se puede desfasar y no deja historia.
3. **Una tabla de apartados solo de agregar, ligada a cada renglón del pedido, con su vencimiento; liberar es otra fila.** El apartado activo se calcula: no liberado y (pedido pagado, o esperando pago sin vencer). La existencia del libro nunca cambia.

**Cómo no vender dos veces la última pieza**
1. `SERIALIZABLE` y reintentos. Funciona, pero cada choque es un error que el comprador ve como lentitud.
2. `SELECT … FOR UPDATE` sobre la existencia. La existencia se calcula del libro y no hay fila que bloquear.
3. **Un *advisory lock* de transacción por (negocio, producto)**, tomado en orden de id para no caer en *deadlock* (bloqueo mutuo). Con el candado, la transacción vuelve a leer libro y apartados y ve lo que la otra ya confirmó.

**Cómo se cobra después**
1. Meter el cobro aquí. Es otra tarea (F3-05) con su proveedor y sus secretos.
2. **Un puerto `PaymentGateway`** con una implementación falsa (`fake`, la única por ahora): al crear el pedido se pide el inicio del pago y se guardan la referencia y el enlace. F3-05 agrega el proveedor real sin tocar los pedidos.

## Decisiones
- **Opciones 2, 3, 3 y 2.**
- **Apartado de 30 minutos por omisión**, que el dueño cambia por negocio entre 5 y 1440 minutos. 30 minutos alcanzan para pagar con tarjeta o transferencia sin dejar fuera de la venta, por mucho tiempo, una pieza que un comprador abandonó.
- **Existencia web = libro − margen − apartados activos.** El margen es el del producto o el de la tienda (ADR 0155). La tienda pública ya muestra «Disponible», «Pocas piezas» o «Agotado» con los apartados restados. Un apartado no es un movimiento del inventario y nada escribe existencia negativa: si no alcanza, el pedido se rechaza.
- **Estados del pedido** (`web_order.status`):

  | Estado | Cómo llega | Apartado |
  | --- | --- | --- |
  | `awaiting_payment` | Al crearse | Activo hasta `expires_at` |
  | `paid` | `WebOrderPayments.confirmPaid` antes de vencer | Activo sin vencer, hasta que F3-06 lo libere con `fulfilled` |
  | `expired` | La tarea programada, al pasar `expires_at` sin pago | Liberado con `expired` |
  | `cancelled` | El dueño en el panel, solo esperando pago y sin vencer | Liberado con `cancelled` |

  Las únicas transiciones son de `awaiting_payment` a otro estado. Un pedido sin pagar que ya pasó su vencimiento se **lee** como `expired` aunque la tarea no haya pasado, y ya no se puede pagar ni cancelar.
- **Núcleo (V61).**
  - `storefront_setting` suma `reservation_minutes` (30), `pickup_enabled` (sí), `delivery_enabled` (no), `delivery_fee_cents` (0) y `delivery_area`; al menos una forma de entrega encendida.
  - `web_order`: UUIDv7, llave de idempotencia única por negocio con la huella SHA-256 del pedido normalizado, entrega, contacto (nombre, teléfono de 10 a 15 dígitos, correo opcional), dirección (obligatoria a domicilio), notas, subtotal, envío y total en centavos, proveedor, referencia y enlace de pago, `placed_at`, `expires_at`, `paid_at`, `closed_at`, `cancelled_by`. No se borra; el *trigger* `web_order_guard_change` impide cambiar lo del pedido, deja escribir la referencia y el enlace de pago una sola vez y solo permite las transiciones de la tabla.
  - `web_order_line`: hasta 30 renglones con nombre, unidad, precio unitario (escala 4) y cantidad (milésimas, piezas enteras) copiados del catálogo, y su importe redondeado como en la caja.
  - `stock_reservation`: uno por renglón, con producto, cantidad y vencimiento.
  - `stock_reservation_release`: una fila por apartado liberado (`expired`, `cancelled`, `fulfilled`).
  - Las cuatro con `tenant_id` y RLS forzada; renglones, apartados y liberaciones solo de agregar (*trigger* y `REVOKE`).
- **Crear un pedido** (`POST /public/storefronts/{slug}/orders`, encabezado `Idempotency-Key` UUIDv7). Una misma llave con el mismo pedido devuelve el mismo (200); con otro pedido, 409 `idempotency_conflict`. Los precios salen del catálogo, nunca del navegador. Rechazos: 409 `product_unavailable` o `insufficient_stock` con los productos, 422 `invalid_order` con el campo, 403 `challenge_failed`. A lo más 100 pedidos esperando pago por negocio. El inicio del pago se pide después de confirmar, fuera de la transacción.
- **Bots y límites.** La tienda no usa Turnstile, así que se reutilizan el reto de trabajo del ADR de autofacturación (`GET …/orders/challenge`, se canjea una vez) y un campo trampa en el formulario. Límites del núcleo por minuto: 120 pedidos en total, 20 por tienda y 120 consultas de pedido por tienda; el panel suma 10 pedidos y 20 retos por IP cada 10 minutos.
- **Vencimiento.** `WebOrderExpiry` corre cada minuto. Encuentra los negocios con pedidos vencidos con la política RLS de búsqueda `web_order_expiry_scan` (sin negocio fijado y con `app.web_order_expiry_scan`, como el ADR 0157). Después, ya dentro de cada negocio, pasa a `expired` solo lo que sigue esperando pago y escribe las liberaciones con `ON CONFLICT DO NOTHING`. Correrla dos veces no libera dos veces.
- **Eventos** (`WebOrderEvent`, versión 1, todos con `eventId`, `tenantId` y `orderId`): `Placed` (total y vencimiento), `Paid` (referencia y hora), `Expired` (hora) y `Cancelled` (quién y hora).
- **Pago (puerto público).** `PaymentGateway.start(PaymentRequest)` devuelve `PaymentStart(reference, checkoutUrl)`. `WebOrderPayments.confirmPaid(orderId, reference)` bloquea el pedido y devuelve `PAID`, `ALREADY_PAID`, `LATE` (vencido o cancelado: el proveedor debe reembolsar) o `NOT_FOUND` (otro negocio u otra referencia).
- **Panel del dueño** (`storefront.manage`). «Pedidos web» lista los pedidos por estado, abre el detalle con el contacto, los renglones y el estado de cada apartado, y cancela un pedido esperando pago. Ahí mismo están los ajustes de cómo recibe pedidos. Cancelar y cambiar ajustes quedan en la auditoría.
- **Contratos.** Sin cambios: los pedidos web no viajan entre la caja y el núcleo.

## Para F3-05 y F3-06
- El proveedor real implementa `PaymentGateway` con `storefront.payments.provider` y llama a `confirmPaid` desde su *webhook*; ante `LATE` reembolsa.
- F3-06 escucha `WebOrderEvent.Paid`, crea la venta y en la misma transacción escribe la liberación `fulfilled` de cada apartado (la venta ya descuenta del libro). Si agrega estados (`fulfilled`, `refunded`), debe ampliar `web_order_guard_change` con una migración nueva y la tabla de estados de este ADR.

## Consecuencias
- El inventario sigue siendo solo de movimientos reales y la caja no ve los apartados: la tienda en línea aparta del margen que el dueño le deja.
- Un pedido pagado aparta sin vencer hasta que F3-06 lo convierta en venta; mientras F3-06 no exista, el dueño lo surte a mano.
- El candado por producto serializa solo los pedidos que comparten productos; la prueba de concurrencia demuestra un solo ganador por la última pieza y que dos carritos en orden contrario no se bloquean.
