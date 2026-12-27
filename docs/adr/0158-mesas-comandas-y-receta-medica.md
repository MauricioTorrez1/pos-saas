# ADR 0158: Mesas y comandas, y receta médica en farmacia

Estado: Aceptada · Fecha: 2026-12-26 · Concreta F4-19 y F4-21. Se apoya en los ADR 0009 (la caja decide sin internet y el núcleo revalida), 0010 (venta pendiente antes de cobrar), 0040 (contratos cerrados y orden de despliegue), 0144 (núcleo primero), 0148 (productos controlados y el diálogo «Antes de cobrar»), 0151 (sucursales) y 0152 (recetas y extras).

## Contexto
El SaaS deja de ser solo de la tlapalería. Un restaurante o una heladería con mesas necesita abrir una cuenta por mesa, ir agregando platillos (con sus extras), mandar la comanda a la cocina o a la barra, mover o juntar mesas y cobrar dividiendo la cuenta. Una farmacia necesita que los medicamentos que lo piden registren la receta (médico, cédula profesional, fecha y folio) y que los antibióticos la **retengan**, con un reporte para el dueño. Las dos cosas deben funcionar sin internet y no deben cambiar la pantalla de venta de la tlapalería.

## Opciones
**Dónde vive la cuenta abierta de una mesa**
1. En el núcleo, compartida entre cajas en tiempo real. Sin internet nadie podría abrir una mesa.
2. **En la caja (SQLite), como una venta en espera que sobrevive al reinicio.** Al cobrar se convierte en una venta normal; solo la venta (con su mesa) sube al núcleo. Un comedor se atiende desde una caja.

**Cómo se cobra**
1. Una pantalla de cobro propia para mesas. Duplica pagos, ticket, cupones, receta, lotes y el estado de la venta.
2. **La cuenta (o la parte elegida) se carga en la pantalla de venta de siempre**, como una cotización (F2-07), y se cobra con el mismo flujo. La venta pendiente guarda qué renglones de la mesa cobra, y al completarse un *trigger* de SQLite los marca cobrados en la misma transacción.

**Cómo llegan las mesas y estaciones a la caja**
1. Un tipo de entidad nuevo en el pull. Una caja vieja no lo conoce y su pull se detiene (rechazado en el ADR 0152).
2. **Un endpoint aparte de configuración del negocio** (`GET /sync/business-setup`): los módulos encendidos, las mesas de la sucursal de la caja y las estaciones con sus productos, completos en cada lectura (son decenas de filas). Una caja vieja nunca lo pide; un núcleo viejo responde 404 y la caja sigue con lo que tenía.

**Dónde se guarda la receta**
1. En la venta, una por venta. Una receta puede no cubrir todos los productos de la venta.
2. **En cada renglón que la pide**, capturada una vez por venta en el diálogo «Antes de cobrar» y copiada a cada renglón con producto que la pide.

## Decisiones
- **Opciones 2, 2, 2 y 2.**
- **Módulos por negocio.** `business_module` (`dining`, `pharmacy`) apagados por omisión; el dueño los enciende en el panel («Módulos», permiso nuevo `module.manage`, solo del dueño). Con `dining` apagado la caja no muestra «Mesas» y la pantalla de venta no cambia. `pharmacy` solo enciende el reporte y la opción de receta en el panel; la regla de receta del producto funciona aunque el módulo esté apagado, para no dejar de pedirla.
- **Mesas (F4-19).** El dueño dibuja el plano en el panel: cada mesa tiene nombre, área («Terraza»), lugares y posición en una cuadrícula de 12×8; se desactiva, nunca se borra. Las **estaciones** («Cocina», «Barra») agrupan productos; un producto está en una estación o en ninguna (va a la primera). Cada caja elige en su configuración la impresora compartida de cada estación; sin una, la comanda sale por la impresora del ticket.
- **Cuenta de mesa en la caja (migración local 54).** `table_order` (abierta, cerrada, unida a otra o cancelada, con comensales) y `table_order_line` (producto, cantidad en milésimas, extras de la ADR 0152, nota para cocina, comanda en la que salió, anulación con motivo, venta que la cobró). Una línea que no ha salido a cocina se quita; una que ya salió se **anula** con motivo y sale una comanda de cancelación. Las mesas, las estaciones y los módulos se guardan en tablas que la lectura del endpoint reemplaza completas.
- **Comandas.** «Enviar a cocina» toma las líneas no enviadas, las agrupa por estación y escribe un `kitchen_ticket` por estación con número consecutivo por día, mesa, mesero, hora, cantidades, extras y notas, en letra grande, sin precios. Imprimir nunca bloquea: si falla, la comanda queda «sin imprimir» y se reimprime.
- **Mover y unir.** Mover lleva la cuenta a una mesa libre. Unir pasa las líneas abiertas de una cuenta a otra y deja la primera como «unida a»; nada se borra.
- **Dividir la cuenta.** El mesero marca qué renglones (y cuántas piezas de cada uno, partiendo el renglón) se cobran ahora; esa parte se carga en la pantalla de venta. El resto sigue abierto. Cuando no quedan renglones abiertos, la cuenta se cierra sola. La división en partes iguales del mismo renglón queda como pendiente.
- **Venta de una mesa.** `sale_dining` (mesa, nombre de la mesa, cuenta y renglones cobrados) se escribe con la venta pendiente; al completarse, el *trigger* marca los renglones cobrados. Una venta cancelada deja los renglones abiertos. `sale.completed` lleva `dining` opcional (`orderId`, `tableId`, `tableName`, `covers`) y el núcleo lo guarda en `sale_dining` (solo agregar).
- **Receta (F4-21).** `product.prescription` (`none`, `required`, `retained`) se cambia en el panel de controles del producto de la caja (misma operación `product.controls_set`, campo opcional `prescription`) y baja en el pull del producto. Si la venta tiene un producto que la pide, el diálogo «Antes de cobrar» pide médico, cédula profesional (de 7 u 8 dígitos), fecha de la receta (no futura, a lo más 180 días) y folio opcional; si alguno es `retained`, la casilla «Se retiene la receta» queda marcada y no se puede quitar. Se guarda `sale_line_prescription` por renglón (solo agregar) y viaja en el renglón de `sale.completed` como `prescription`. Nunca necesita internet.
- **Reporte para el dueño.** `GET /reports/controlled-sales?from&to` (permiso nuevo `controlled.sale.view`, solo del dueño, porque lleva datos de médicos) lista cada renglón con receta: día, folio de la venta, producto, cantidad, médico, cédula, fecha y folio de la receta, si se retuvo y quién vendió. El panel lo muestra en «Ventas con receta» con descarga CSV.
- **Núcleo (V59).** `business_module`, `dining_table`, `kitchen_station`, `kitchen_station_product` (configuración editable, con auditoría), `product.prescription` con `product_controls_change.prescription`, `sale_line_prescription` y `sale_dining` (solo agregar). Todas con `tenant_id` y RLS forzada. Módulo nuevo `dining`. Como `sale_line`, la receta y la mesa no referencian `product` ni `dining_table`: **una venta nunca va a cuarentena por su receta o su mesa**.
- **Contratos 0.11.0 → 0.12.0.** Campos opcionales `prescription` (renglón de venta y `product.controls_set`), `dining` (venta) y `prescription` en el pull del producto; esquema nuevo `business-setup-response`.
- **Orden de despliegue.** Núcleo con V59 primero (el push es cerrado: un núcleo viejo manda a cuarentena ventas con `dining` o `prescription`), después el panel, y al final la caja con la migración local 54. Una caja vieja sigue igual: no pide la configuración e ignora `prescription` del pull.

## Consecuencias
- La tlapalería no ve ningún cambio: sin módulo de mesas ni productos con receta, la venta, el ticket y la sincronización son idénticos.
- Dos cajas en el mismo comedor no comparten las cuentas abiertas: cada mesa se atiende desde la caja que la abrió. Compartirlas necesita un servidor local o internet y queda pendiente.
- Las comandas no suben al núcleo; solo la venta con su mesa. El tiempo de cocina y la productividad por mesero quedan para después.
- Pendientes: división en partes iguales, propinas, reservaciones, pantalla de cocina (KDS) y un reporte de ventas por mesa en el panel.
