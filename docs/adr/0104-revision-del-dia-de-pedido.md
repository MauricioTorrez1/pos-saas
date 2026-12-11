# ADR 0104: Revisión del día de pedido y mínimo en el panel del producto

Estado: Aceptada · Fecha: 2026-12-10 · Concreta E1-70. Se apoya en los ADR 0059 (pedido al proveedor como borrador), 0063 (bitácora de faltantes), 0064 («Pedir más» desde el panel), 0089 (proveedores con plazos y punto de reorden), 0096 (mínimos y máximos en bloque) y 0098 (avisos compactos).

## Contexto
El dueño pidió: «configurar un día o días de la semana para preguntarle al usuario realizar el pedido, que esos días se vaya iterando cada producto faltante (o con pocas piezas) con dos botones, Sí pedir o No pedir, y que al seleccionar Sí se agregue al pedido; y en el panel de cada producto (F10) configurar el número de unidades mínimas». La caja ya tenía mínimo, punto de reorden y máximo por producto (F2-12, F2-16), el reporte de reorden y «Pedir más», pero nada que recordara revisar ni un lugar en F10 para el mínimo.

## Decisiones

### Un solo «mínimo»
- El campo de F10 «Mínimo de piezas (aviso de faltante)» escribe el **mismo** `product_reorder_level` de F2-12 con `setReorderLevel` (auditado y enviado al núcleo como `reorder_level.set`). No hay un segundo concepto. Junto a él va el máximo (opcional, hasta dónde pedir); el punto de reorden de «Niveles» se conserva y se muestra.
- Se valida en la unidad del producto: enteros para piezas, hasta 3 decimales para kg, m y l. El mínimo no se puede borrar desde F10 (no existe esa operación en el contrato); se cambia por otro.

### Qué productos entran
- Los activos con niveles cuya existencia (suma del libro) está **en o bajo el punto de reorden** (el mínimo cuando no hay punto), igual que el reporte de reorden.
- Los **sin niveles** solo si están **agotados (≤ 0) y se vendieron en los últimos 90 días**; si no, entraría todo el catálogo nunca contado.
- A lo más 300 por revisión, por nombre.
- La bitácora de faltantes (E1-49) no tiene producto ni proveedor, así que no se itera: al final se recuerdan los pendientes pedidos en los últimos 7 días.

### Qué muestra cada producto
- Nombre, existencia, mínimo, cantidad sugerida y de dónde sale: hasta el máximo si lo hay; si no, lo del último pedido enviado; si no, el doble del punto de reorden; si no, una unidad.
- Proveedor principal (el de menor costo de lista entre los activos con código, como el reporte de reorden), su costo **con IVA** (costo de lista sin IVA más la tasa del producto), y la última venta.
- Proveedor y cantidad se pueden cambiar; la lista ofrece primero los que tienen código y luego cualquier proveedor activo «(sin código)».

### Horario
- Se guarda en `register_setting` (`order_review_schedule`, JSON), sin tabla nueva: días de la semana globales, días opcionales por proveedor (el día que pasa su vendedor: ese día solo se revisan sus productos y él va primero), a quién se le pregunta (solo al dueño, o a quien entre) y cuándo (al entrar o al abrir la caja). Un día global revisa todo aunque también sea de un proveedor.
- El día es el **local del negocio** (`America/Mexico_City`, `localDayOf`), no el de UTC ni el de la computadora. Lo decide el proceso principal.
- Cambiarlo pide dueño o su PIN y queda en la bitácora (`order_review.schedule_set`). De fábrica no hay días: la caja nunca pregunta sola.

### Cómo pregunta
- **Nunca abre un diálogo sola.** Muestra un aviso compacto «Día de pedido» con «Revisar pedido» y «Recordarme más tarde» (lo oculta una hora). Así no interrumpe una venta a medias.
- Se ofrece si hoy es día de revisión, no se ha terminado, queda algo sin contestar, la persona es a quien se pregunta y llegó el momento elegido.
- También se abre a mano: Pedido → «Día de pedido» (F8) → «Revisar ahora» (F5), cualquier día (entonces revisa todo).

### Respuestas
- «Sí, pedir» (Enter) usa `orderMore` con cantidad: agrega al borrador más nuevo del proveedor o crea uno, con su código y costo, y pide el PIN del dueño a una cajera, como en todas partes. «No pedir» (Esc) no escribe pedidos ni pide PIN.
- Cada respuesta se guarda por día y producto (`order_review_answer`, migración local 37), así que cerrar con «Seguir después» y volver retoma en el primer producto sin contestar. Contestar otra vez cambia el borrador: otra cantidad reemplaza el renglón, otro proveedor lo mueve, «No» lo quita (mientras siga en borrador).
- «Atrás» (F3) vuelve al anterior con su respuesta; «Terminar» (F2) marca el día (`order_review_day`) para no volver a preguntar hoy y muestra el resumen: pedidos y no pedidos, borradores por proveedor con «Revisar y enviar», y los faltantes de la bitácora.
- Las respuestas son estado de trabajo de esta caja y no viajan al núcleo; lo que importa, el pedido, ya es un documento que se sincroniza al enviarse.

## Consecuencias
- Caja 0.2.31 con la migración local 37; `OrderMoreRequest` acepta `quantityMilli`; nuevo puente `orderReview`. Sin cambios en el núcleo ni en el contrato.
- Si la caja queda abierta pasada la medianoche, la revisión responde `day_changed` y pide abrirla de nuevo.
- Con varias cajas, cada una recuerda sus propias respuestas.

## Alternativas descartadas
- **Un campo «mínimo» nuevo en el producto:** habría dos números que dicen lo mismo y el reporte de reorden no coincidiría.
- **Abrir la revisión como diálogo al entrar:** interrumpiría una venta y la cajera lo cerraría sin leer.
- **Agregar al pedido sin borrador, directo como enviado:** el dueño debe revisar y mandar el pedido; el borrador ya es ese paso.
- **Guardar las respuestas solo en la pantalla:** se perderían al cerrar o reiniciar y no se podría retomar.
