# ADR 0147: Lotes y caducidades, números de serie y restricción de edad

Estado: Aceptada · Fecha: 2026-12-25 · Concreta F4-16, F4-17 y F4-20. Se apoya en los ADR 0009 (la caja decide sin internet y el núcleo revalida), 0011 (cantidades en milésimas con unidad), 0030 (una venta completada no se edita), 0040 (contratos cerrados y orden de despliegue), 0046 (libro de inventario inmutable) y 0144 (núcleo primero cuando la caja manda campos nuevos).

## Contexto
La tlapalería vende casi todo por cantidad: tornillos, cable, pintura a granel. Unos cuantos productos necesitan más control: la pintura, los selladores y los pegamentos caducan; las herramientas eléctricas llevan número de serie y garantía (y llegan a reparación, F2-17 a F2-25); el thinner y algunos solventes no se venden a menores. Había que agregar esos controles **solo a los productos que los necesitan**, sin un paso extra para el resto (RNF-13), sin romper el libro de inventario inmutable y sin depender de internet para cobrar en efectivo.

## Opciones
**Dónde vive el lote**
1. Una columna `lot_id` en `stock_movement`. Cambia el libro que ya usan los reportes, el costo promedio y el corte, y obliga a migrar todos los movimientos viejos.
2. Un inventario aparte por lote que sustituye al del producto. Duplica la existencia y las dos cuentas se separan.
3. **Un sub-libro por lote junto al libro del producto.** `stock_movement` no cambia: la existencia del producto sigue siendo la suma de sus movimientos. `stock_lot_movement` dice cuánto de esa existencia está en cada lote; lo que no está en ningún lote es la diferencia.

**Qué hace la caja con un lote o una serie que no cuadra**
1. Bloquear la venta. Rompe la regla de vender sin internet y frena la fila por un dato de control.
2. **Vender siempre y dejar el dato a la vista.** Si los lotes no alcanzan, el resto de la línea sale sin lote; una serie que la caja nunca vio se registra con la venta; en el núcleo, una serie que choca se audita.

## Decisiones
- **Opción 3 y opción 2.**
- **Controles por producto, opcionales.** `product.stock_tracking` (`none`, `lot`, `serial`; serie solo para productos por pieza) y `product.age_restricted`. Todo producto empieza en `none` y sin restricción. El dueño (o un cajero con su PIN) los cambia en el panel del producto; la caja manda `product.controls_set` y el núcleo los publica en el feed del producto (`tracking` y `ageRestricted`, siempre juntos).
- **Lotes (F4-16).** Un lote es producto + código (en mayúsculas) + caducidad opcional. El núcleo identifica el lote por producto y código, así dos cajas que capturan el mismo código llegan al mismo lote; su id es el que le dio la primera caja. Saldo del lote = suma de sus movimientos (`receipt`, `registration`, `sale`, `return`, `write_off`).
- **FEFO** (*first expired, first out*: primero en caducar, primero en salir). Al completar la venta, la caja toma primero el lote que eligió el cajero (aunque esté caducado), después los lotes vigentes por caducidad más cercana (los que no tienen caducidad al final) y nunca un lote caducado que nadie eligió. Lo que no alcanza sale sin lote. La pantalla muestra bajo la línea el lote del que saldrá y permite cambiarlo con un clic; no hay paso extra al cobrar.
- **Series (F4-17).** Una serie es única por negocio (`product_serial`, en mayúsculas). Su estado es su último movimiento (`receipt`, `registration`, `sale`, `return`). Al cobrar una venta con productos por serie, un solo diálogo «Antes de cobrar» pide escanear una serie por pieza; rechaza una serie vendida o de otro producto y acepta una que la caja nunca vio (se registra con la venta). Una devolución regresa las series vendidas en esa línea. La recepción de reparaciones muestra cuándo entró y cuándo se vendió la serie, el enlace compra → venta → garantía.
- **Restricción de edad (F4-20).** Si la venta lleva un producto restringido, el mismo diálogo pide confirmar que el comprador es mayor de 18 años, **una vez por venta**. Se guarda quién confirmó y cuándo (`sale_age_check`) y viaja en la venta como `ageCheck`. Nunca necesita internet.
- **Recepción.** La recepción contra pedido y la recepción rápida piden lote y caducidad, o las series, solo en los renglones de productos controlados. Son opcionales: lo que llega sin lote suma a la existencia sin lote. Las series deben ser una por pieza y no estar ya en la tienda.
- **Existencia que ya estaba.** Al activar el control, el dueño registra en lotes o series lo que ya hay en anaquel (`controlled_stock.registered`); solo se mueve el sub-libro, la existencia no cambia, y nunca más de lo que hay sin registrar.
- **Avisos de caducidad.** La barra de avisos de la caja muestra los lotes que caducan en 30 días o ya caducaron con existencia. Desde la lista el dueño los da de baja como merma: un `stock.adjusted` de tipo `waste` que lleva `lot`.
- **Caja (migración local 50).** Columnas nuevas en `product` y tablas `stock_lot`, `stock_lot_movement`, `product_serial`, `serial_movement`, `sale_line_choice` (la serie o el lote elegidos mientras la venta está pendiente) y `sale_age_check`, todas de solo agregar con *triggers*.
- **Núcleo (V46).** Las mismas columnas en `product` (con `CHECK` de serie solo por pieza) y las tablas `product_controls_change`, `stock_lot`, `stock_lot_movement`, `product_serial`, `serial_movement` y `sale_age_check`, con `tenant_id`, RLS forzada, de solo agregar y sin `UPDATE`/`DELETE` para `pos_app`. El módulo nuevo `traceability` (`ControlledStock`) lo llaman ventas, devoluciones, compras e inventario dentro de su propia transacción. Como `sale_line`, los lotes y las series no referencian `product`: **una venta nunca va a cuarentena por sus lotes o series**. Una serie de otro producto, o recibida mientras sigue en la tienda, se queda fuera del libro y se audita como `serial.duplicate`.
- **Contrato** (`packages/contracts` 0.6.0). Operaciones nuevas `product.controls_set` y `controlled_stock.registered`; campos opcionales `lots` y `serials` en renglones de venta, devolución y recepción, `ageCheck` en la venta y `lot` en `stock.adjusted` (solo merma). En el pull, `tracking` y `ageRestricted` del producto (`dependentRequired` en ambos sentidos). Toda operación conserva su UUIDv7 y su llave de idempotencia (`changeId`, `entryId`, ids de renglón).

## Consecuencias
- **Orden de despliegue:** el núcleo con V46 va primero. Un núcleo anterior mandaría a cuarentena las operaciones nuevas y los renglones con `lots`/`serials`, porque su esquema es cerrado; con el núcleo nuevo una caja vieja sigue igual (no manda nada nuevo e ignora los campos nuevos del pull).
- Los lotes y series viajan de la caja al núcleo, pero todavía no bajan a otras cajas: con dos cajas, cada una conoce sus propios lotes y series. Bajar `stock_lot`/`product_serial` por el feed queda como seguimiento; mientras tanto el núcleo ya une los lotes por código y audita las series que chocan.
- Una serie desconocida vendida sin conexión se acepta. Es el costo de no bloquear la venta, y queda en el historial de la serie.
- La caducidad se compara con el día local de la caja; un lote vence al terminar el día que dice su etiqueta.
