# ADR 0095: Los conteos cíclicos son ciegos, guardan la existencia de cuando empezaron, y al aprobarse sus diferencias son ajustes del libro; los mínimos y máximos se guardan en bloque

Estado: Aceptada · Fecha: 2026-12-07 · Concreta F2-16. Se apoya en los ADR 0003 (inventario como libro inmutable), 0032 (ajustes con motivo y bitácora), 0040 (outbox) y 0089 (niveles de reorden).

## Contexto
Hasta hoy la existencia se corregía producto por producto con un ajuste «Sobrante» o «Faltante» desde el kardex. Contar toda la tienda de una vez es imposible en una tlapalería abierta; RF-033 pide conteos cíclicos que generen ajustes, y F2-16 también pide configurar mínimos y máximos sin abrir un pedido por producto. Los productos todavía no tienen categoría ni ubicación.

## Decisiones

**Qué contar.** Un conteo toma hasta 100 productos de una de cuatro formas: buscando por nombre o código, la clase A (los productos que, del más vendido hacia abajo, suman el 80 % de lo vendido en 90 días), al azar, o lo que está en su punto de reorden o abajo. Cuando haya categorías y ubicaciones se agregan como otras formas.

**Conteo ciego con foto de la existencia.** La migración local 34 crea `cycle_count` (folio `CC-0001`, cómo se eligió, quién y cuándo), `cycle_count_line` (producto y la existencia del libro al empezar) y `cycle_count_close` (aprobado o descartado, quién y quién autorizó). La hoja que ve quien cuenta nunca trae la existencia. Lo contado se puede teclear de nuevo mientras el conteo esté abierto; al cerrarse nada cambia (disparadores). La diferencia es contra la existencia de cuando empezó, y la revisión marca «se movió durante el conteo» si el producto tuvo ventas o entradas después, para que el dueño lo revise antes de aprobar.

**Aprobar es ajustar el libro.** Al aprobar, cada renglón contado con diferencia escribe un movimiento `adjustment` con el motivo «Conteo cíclico CC-0001», su bitácora y su operación `stock.adjusted`, en una sola transacción con el cierre del conteo. El valor de la diferencia se calcula con el costo efectivo del producto. Solo el dueño, o un cajero con el PIN de un dueño. Un renglón vacío no se ajusta. Descartar cierra sin tocar la existencia.

**Sin tipos nuevos hacia el núcleo.** Los ajustes viajan como el `stock.adjusted` de siempre, que el núcleo ya guarda en `inventory`. El conteo en sí es un documento de la caja; si después hace falta en el núcleo se agrega un tipo.

**Mínimos y máximos en bloque.** «Mínimos y máximos» elige productos igual que el conteo, muestra lo que hay y la venta diaria de 90 días, y guarda el mínimo, el punto de reorden y el máximo de todos los que cambiaron con una sola aprobación y en una transacción; cada uno se audita y viaja como `reorder_level.set`, igual que uno solo.

**Pantallas.** En «Pedido al proveedor», **F6** «Conteo cíclico» y **F7** «Mínimos y máximos». En el conteo, **F2** empieza, revisa y aprueba; **F8** descarta; **Esc** regresa a contar. Funcionan sin internet.

## Alternativas descartadas
- **Mostrar la existencia mientras se cuenta.** Sesga el conteo: se escribe lo que dice la pantalla.
- **Comparar contra la existencia al guardar.** Una venta durante el conteo se volvería diferencia; la foto al empezar y la marca de movimiento son más honestas.
- **Un tipo de movimiento `cycle_count`.** Obligaría a cambiar el contrato y el núcleo; el motivo ya distingue el ajuste.
- **Clasificación ABC por unidades.** Un tornillo vende muchas piezas y vale poco; se clasifica por valor vendido.

## Consecuencias
- La existencia sigue siendo la suma del libro; un conteo nunca la sobrescribe.
- Categorías, ubicaciones y conteos programados quedan para después.
