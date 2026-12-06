# ADR 0088: Proveedores con condiciones que viajan al núcleo y pedidos sugeridos calculados en la caja

Estado: Aceptada · Fecha: 2026-12-05 · Concreta F2-11 y F2-12. Se apoya en los ADR 0001 (monolito modular), 0011 (dinero en enteros), 0040 (outbox de la caja), 0046 (recepción idempotente en el núcleo), 0048 (cambios hacia la caja con cursor) y 0059 (pedido al proveedor en la caja), y cambia el plan que el ADR 0059 dejó para F2-12.

## Contexto
E1-44 (ADR 0059) ya dejó en la caja casi todo lo que F2-11 pedía: proveedores con nombre único, contacto, notas y baja lógica; uno o varios códigos del proveedor por producto con costo de lista y presentación (la relación muchos a muchos con atributos); pedidos en borrador y enviados, inmutables; y un mínimo y un máximo por producto con sugerencias **F7** dentro de un pedido. También mandaba `supplier.upserted`, `supplier_product.upserted` y `purchase_order.sent` al núcleo, que los ponía en cuarentena porque no conocía esos tipos. F2-15 quedó cubierta por el comparador de E1-52 y E1-65.

Faltaba: que el núcleo guarde proveedores y pedidos (y que otra caja los reciba), las condiciones del proveedor que necesitan F2-12 y F2-14 (días de crédito y de entrega), un punto de reorden aparte del mínimo, y un reporte que diga, para todo el catálogo y no solo para un pedido abierto, qué pedir a quién.

## Decisiones

**Las condiciones viajan dentro de `supplier.upserted`.** El proveedor gana `payment_terms_days` (días de crédito desde que llega la mercancía, 0 a 365, 0 es contado) y `lead_time_days` (días que tarda en entregar, opcional). Van como campos opcionales del mismo tipo, así que una caja vieja sigue siendo válida (cambio aditivo). Migración local 29.

**El núcleo tiene un módulo `purchasing` (Flyway V20).** Guarda `supplier`, `supplier_product_code`, `purchase_order`, `purchase_order_line` y `product_reorder_level`, cada una con `tenant_id` y RLS forzada. El pedido y sus renglones son de solo agregar (disparador y `REVOKE`), y un proveedor nunca se borra. `PurchasingOperationRecorder` recibe los cuatro tipos:
- el proveedor gana si su revisión es mayor (la caja manda el estado completo); un nombre que ya usa otro proveedor va a cuarentena;
- los códigos reemplazan la lista de ese proveedor y producto, y piden un proveedor conocido;
- el pedido pide un proveedor conocido, un total que sea la suma de sus renglones y un folio que no exista para esa caja;
- los niveles se reemplazan, o se borran si el mínimo viene vacío.

Cada uno escribe su bitácora en la misma transacción. El módulo no toca las tablas de otro (ADR 0001); la recepción de F2-13 escribirá el inventario por la API del módulo `inventory`.

**El proveedor regresa a las cajas por el feed.** El núcleo publica cada proveedor guardado como `supplier` en `ChangePublisher`, y la caja lo aplica en `ChangeApplier` solo si su revisión es mayor que la local; si el nombre choca con otro proveedor local, lo salta. Así dos cajas del mismo negocio comparten proveedores. Los códigos y los pedidos todavía no bajan: hoy hay una sola caja por tienda y nadie los necesita en otra.

**Punto de reorden, mínimo y máximo.** `product_reorder_level` gana `reorder_point_milli`, entre el mínimo y el máximo. Con existencia en el punto de reorden o abajo, el producto se sugiere; en el mínimo o abajo, es **urgente**. Sin punto de reorden, el mínimo hace de punto, que es como siguen funcionando los niveles anteriores. Lo que se pide llena hasta el máximo, o hasta el doble del punto si no hay máximo; con existencia negativa se pide también lo que falta para llegar a cero. Los niveles viajan con el tipo nuevo `reorder_level.set`, con `authorizedBy`, porque F2-16 los va a capturar en bloque y otra caja debe verlos.

**La sugerencia se calcula en la caja, no en el servidor.** El ADR 0059 planeaba una tarea programada en el núcleo. Se descarta: la caja vende sin internet, sabe su existencia al instante y es donde el dueño arma el pedido; el núcleo recibe los movimientos tarde. «Reorden» (**F4** en «Pedido al proveedor») agrupa los productos bajos por su proveedor más barato con código (primero el que tiene costo, después el costo menor, después el nombre), con la venta diaria de los últimos 30 días y los días que alcanza la existencia, el importe estimado y si ya está en un borrador. Los productos sin proveedor van al final, en «Sin proveedor». **F2** «Crear borradores» agrega lo que falta de cada proveedor marcado a su borrador más nuevo o abre uno, respetando el máximo de renglones, y ofrece abrirlos. Nada se envía solo: el dueño revisa y envía (**F4**), como en E1-44.

**Quién.** El dueño. Un cajero ve el reporte y escribe el PIN de un dueño para crear borradores o cambiar condiciones y niveles, igual que en E1-44.

## Alternativas descartadas
- **Tarea programada en el núcleo (Spring Scheduling).** Necesita internet, llega tarde y obliga a bajar el pedido a la caja; no aporta nada mientras haya una caja por tienda.
- **Un tipo nuevo para las condiciones.** Más tipos para el mismo estado; el proveedor ya viaja completo.
- **Guardar la sugerencia como documento.** Es un cálculo que cambia con cada venta; lo que se guarda es el borrador que el dueño revisa.
- **Bajar también códigos y pedidos a las cajas.** Sin una segunda caja que los necesite, sería código sin uso.

## Consecuencias
- F2-13 compara la recepción con `purchase_order` en la caja y en el núcleo, y F2-14 saca el vencimiento de `payment_terms_days`.
- F2-16 reutiliza `reorder_level.set` para la captura en bloque de mínimos y máximos.
- Los niveles que existían antes de la migración se quedan en la caja hasta que el dueño los vuelva a guardar; solo entonces viajan.
- Un proveedor dado de alta con el mismo nombre en dos cajas sin conexión queda en cuarentena en el núcleo y el dueño lo resuelve.
