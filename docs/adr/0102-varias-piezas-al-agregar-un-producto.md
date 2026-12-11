# ADR 0102: Varias piezas al agregar un producto con `12*` y la cantidad de la línea

Estado: Aceptada · Fecha: 2026-12-10 · Concreta E1-72. Se apoya en los ADR 0011 (cantidades en milésimas), 0040 (venta por peso o medida, E1-08) y 0086 (venta por importe, E1-64).

## Contexto
El dueño pidió: «al momento de ingresar un producto (escaneado, por código o nombre) dar la opción de ingresar varios». Hasta ahora una línea de piezas crecía de una en una: escanear otra vez o `+`. Vender 100 pijas eran 100 escaneos o 99 `+`. Lo que se pesa o se mide ya pedía la cantidad en un diálogo.

## Decisiones
- **Multiplicador antes del producto.** La cajera escribe un número y `*` en la caja de búsqueda (`12*`, también con el `*` del teclado numérico). El número sale de la caja, aparece un indicador «× 12» a la derecha y el siguiente producto que se agrega (escaneado, por código, por nombre con Enter o con clic) entra con esa cantidad. Se usa una vez: el siguiente escaneo vuelve a sumar uno. `Esc`, cancelar la venta o agregar el producto lo quitan.
- **Validación con el producto, no antes.** Al oprimir `*` solo se revisa que sea un número mayor que cero, con máximo 3 decimales y hasta 9999. Al llegar el producto: las piezas van enteras (`1.5*` en un martillo avisa «se vende por pieza» y no agrega nada); lo que se mide toma la cantidad directo (`2.5*` y cable agrega 2.5 m sin abrir el diálogo) y, si pasa lo que se vende de una vez (E1-08), abre el diálogo de cantidad con ese número para confirmar con F2.
- **`*` que no sigue a un número se escribe.** «tornillo*» sigue siendo texto de búsqueda; así el multiplicador no estorba a nadie.
- **Cantidad de la línea.** `*` con la caja vacía, o `Mayús F3` (acción nueva `lineQuantity`, configurable en Ajustes), abre «Cantidad de …» con la cantidad actual de la línea seleccionada; Enter la cambia. Es el mismo diálogo de cantidad de E1-08 y E1-64 (con importe en F3), así que los mensajes y reglas son los mismos; cero no se acepta (quitar sigue siendo `Supr`).
- El multiplicador se guarda en una referencia además del estado de la pantalla: la búsqueda por código es asíncrona y el producto debe tomar el multiplicador que había al oprimir Enter, no el de un render viejo.

## Consecuencias
- Sin cambios en el proceso principal, la base de datos ni el contrato: la línea sigue siendo cantidad × precio y el escaneo repetido sigue sumando.
- El pie de la caja recuerda «12 * · Varias piezas»; la tecla nueva aparece en Ajustes.

## Alternativas descartadas
- **Preguntar la cantidad en cada producto:** frenaría el caso más común, una pieza por escaneo.
- **`12x` en lugar de `12*`:** choca con nombres como «12x1» o medidas; `*` no aparece en los nombres del catálogo y está en el teclado numérico, junto a `+` y `−`.
- **Multiplicador que se queda puesto:** fácil olvidarlo y cobrar 12 de lo siguiente.
