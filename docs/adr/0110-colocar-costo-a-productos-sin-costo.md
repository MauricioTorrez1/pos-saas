# ADR 0110: Colocar costo a los productos sin costo, uno por uno

Estado: Aceptada · Fecha: 2026-12-16 · Concreta E1-76. Se apoya en los ADR 0011 (dinero en enteros), 0058 (editar un producto en F10), 0067 (proveedores en el producto), 0088 (vincular un producto con la lista del proveedor), 0098 (avisos compactos y menú), 0103 (costos con IVA en «Resumen») y 0105 (actualizar la caja sin perder datos).

## Contexto
El catálogo que vino de Eleventa trae muchos productos sin costo. Mientras no lo tengan, su venta cuenta pero su costo no, y la utilidad del estado de resultados, de «Resumen» y del reporte del día sale más alta de lo real. Los avisos ya decían cuántos eran, pero para arreglarlo había que buscar cada producto en F10. El dueño pidió un botón en esos avisos, un panel propio en un menú de arriba y un recorrido que muestre un producto a la vez con «Costo c/IVA» y «Costo s/IVA» editables, «Listo» en verde (Enter) y «Terminar luego» en naranja (Esc), el avance, una forma de saltar y el costo de la lista del proveedor como sugerencia.

## Decisiones

### Qué es «sin costo»
- La misma regla con la que F10 escribe «Sin costo»: el producto no tiene costo capturado (`product.unit_cost_e6`) y ningún movimiento del libro trae costo. Así el recorrido nunca pide un costo que F10 ya muestra.
- Solo productos **activos**: uno dado de baja no se vende ni se pide. Se deja fuera el renglón de «Varios».

### Orden
- Primero los vendidos en los últimos 90 días (más ventas primero), porque son los que inflan la utilidad de los avisos; luego los que tienen existencia, porque cuentan en el valor del inventario; después por nombre.
- Elegir un producto de la lista empieza ahí y da la vuelta: visita cada producto una vez. El avance «3 de 41» se cuenta sobre esa vuelta.

### Guardar es lo mismo que en F10
- «Listo» manda **la misma petición** `updateProduct` del panel del producto, con la revisión que se cargó y el resto de los campos tal como están. Por eso el permiso (dueño, o el PIN del dueño para una cajera), la bitácora (`product.update` con «cost no cost -> $X»), el candado de revisión, la operación para el núcleo y la consistencia con el costo promedio (E1-28, E1-43) son exactamente los de F10. No hay un segundo camino para escribir costos.
- El costo se guarda **sin IVA, en millonésimas de peso** (`unit_cost_e6`), la escala mayor que ADR 0011 da a los costos unitarios; el pedido mencionaba e4, pero la caja guarda los costos en e6 desde E1-42 y cambiarlo rompería F10, los reportes y el contrato.
- Las dos cajas son editables. La que se escribió al último es la verdad: escribir «Costo c/IVA» calcula «Costo s/IVA» con el IVA del producto (exento sin cambio) y viceversa, con aritmética de enteros. Así el redondeo de la caja calculada nunca cambia lo que la persona tecleó.
- La cajera escribe el PIN una vez por vuelta; si es incorrecto se borra y el servicio lo anota en la bitácora, como siempre.
- Antes de mostrar cada producto se lee otra vez: si alguien le puso costo mientras tanto, o se dio de baja, se pasa solo al siguiente.

### Sugerencia del proveedor
- La lista de precios vinculada al producto (E1-51, E1-66) más barata por unidad base y sin IVA, con el nombre del proveedor. Es solo una sugerencia: F4 la copia a las cajas y la persona decide con Enter.

### Dónde aparece
- **Inventario → «Productos sin costo»** (`Mayús F1`, cambiable en Ajustes como las demás teclas): el panel con la lista ordenada (hasta 200 renglones a la vista; el recorrido pasa por todos) y «Empezar» (Enter) o «Colocar costo» en cualquier renglón. «Terminar luego» regresa a la lista, leída otra vez.
- **Cada aviso que cuenta productos sin costo** lleva el botón «Colocar costo»: el estado de resultados («… se vendieron sin costo»), «Resumen» → «Rentabilidad», «Resumen» → «Inventario» (con existencia y sin costo) y el «Reporte del día» de Administración. Desde un aviso el recorrido se abre **encima** de la pantalla y empieza de una vez; «Terminar luego» la cierra y, si se guardó algo, esa pantalla vuelve a leer sus cifras para que el aviso baje al momento.
- Inventario es el menú: el costo es un dato del producto, y ahí viven los faltantes y el pedido.
- Los archivos (Excel, PDF, reporte ilustrado) no llevan botón: no son pantallas.

### Teclas del recorrido
- Enter = Listo, Esc = Terminar luego, F3 = Saltar, F4 = usar la sugerencia. Enter en las cajas del costo no salta a la siguiente caja: guarda.

### El reporte del día cuenta el costo capturado
- El «Reporte del día» de Administración solo miraba el último costo del libro, así que un costo capturado en F10 (o aquí) no quitaba su aviso. Ahora usa la misma regla que F10: el costo capturado gana y, sin él, el último del libro.

### Base de datos
- Sin migración: el recorrido solo lee, y escribe por el camino de F10. Actualizar la caja no toca datos (ADR 0105).

## Consecuencias
- El dueño arregla los costos donde ve el problema, en minutos y con el teclado, y la utilidad de los reportes se vuelve real.
- Un costo capturado aquí es idéntico a uno de F10: mismo registro, misma bitácora, misma sincronización.
- Saltar no se recuerda entre aperturas: los saltados siguen en la lista y salen en su lugar la próxima vez.
