# ADR 0086: Vender por importe lo que se pesa o se mide

Estado: Aceptada · Fecha: 2026-12-05 · Concreta E1-64. Extiende el ADR 0028 (cantidades medidas, E1-08) y se apoya en los ADR 0011 (precisión monetaria), 0022 (librería de dinero) y la venta a otro precio de E1-48.

## Contexto
En la tlapalería el cliente pide «$10 de estopa» o «$20 de alambre», no «0.208 kg». Hasta ahora el diálogo de cantidad (ADR 0028) solo aceptaba kilos, metros o litros, y la cajera hacía la división en la calculadora. El dueño pidió poder escribir el importe y ver la cantidad equivalente.

Dividir un importe entre un precio casi nunca da una cantidad exacta de milésimas, y la línea se cobra con la regla de siempre: `redondeo_mitad_arriba(precio_e4 × cantidad_mili / 100000)` (ADR 0011). Hay que decidir cómo se redondea la cantidad y qué pasa con el centavo que sobra.

## Opciones
**Cómo se redondea la cantidad**
1. **La cantidad más grande cuyo importe de línea no pasa lo que pidió el cliente.** Nunca se cobra de más; la línea puede quedar uno o varios centavos abajo ($10 de clavo a $45/kg son 0.222 kg y $9.99).
2. **Redondear la cantidad al más cercano.** A veces cobra un centavo de más de lo que el cliente pidió, y eso se discute en el mostrador.
3. **Cobrar exactamente lo pedido y guardar la cantidad que resulte.** Rompe la regla de que el importe sale de cantidad × precio, y la línea no se podría volver a calcular ni en el núcleo ni en una devolución.

**Qué modo abre el diálogo**
1. **El último que se usó con ese producto en esta caja**, y cantidad para los demás.
2. **Un ajuste del dueño por producto o global.** Necesita columnas, migración, contrato de sincronización y una pantalla más para algo que la cajera ya demuestra con el uso.
3. **Siempre cantidad.** Obliga a oprimir F3 cada vez con la estopa, que se vende casi siempre por importe.

## Decisión
- **Opción 1 en las dos preguntas.**
- **La regla.** `cantidad_mili = piso((importe_centavos × 100000 + 49999) / precio_e4)`, y para piezas se baja al múltiplo de 1000. Es exactamente la cantidad más grande cuyo importe de línea, con el redondeo de siempre, no pasa el importe pedido: el redondeo mitad arriba deja que `precio × cantidad` llegue hasta medio centavo menos uno por encima del importe. Después la línea se calcula con `lineAmountCents` como cualquier otra; la cantidad es lo único que se guarda. Vive en `quantityForAmount` (TypeScript, `@pos-saas/money`) y `QuantityForAmount.of` (Java, `pos.money`), y los casos de `packages/contracts/cases/quantity-for-amount.json` mantienen iguales a los dos: el ejemplo del dueño ($10 de estopa a $48/kg son 0.208 kg y $9.98), metros, litros, un precio especial y un precio único, piezas, y los rechazos.
- **Rechazos.** Un importe negativo es `negative_input`; cero, o un importe que no alcanza ni la cantidad más chica (0.001 de la unidad o una pieza), es `amount_too_small` (código nuevo), y la caja dice cuál es el mínimo («No alcanza para 0.001 kg. El mínimo es $1.00»). Un producto sin precio no se puede convertir: `zero_price` (código nuevo), y la caja pide capturar la cantidad. Un cálculo que pasa un `long` de Java es `overflow`, como en el resto de la librería.
- **El precio que se usa es el que cobra la línea.** Si la venta ya tiene una línea de ese producto a otro precio (venta a otro precio de E1-48, o el precio de una cotización), el diálogo convierte y muestra el importe con ese precio, porque la cantidad nueva se suma a esa línea. Cuando lleguen las listas de precios por cliente (F2), basta con pasarle al diálogo el producto con su precio de lista.
- **La pantalla.** El diálogo tiene dos modos, «Cantidad (kg)» e «Importe $», con F3 para cambiar (está escrito junto a los botones) o un clic. Al cambiar, la caja se vacía, para que un 2 escrito como kilos nunca se lea como $2. En modo importe se ven la cantidad que alcanza, el importe de la línea y, si son distintos, «Se cobra $9.98 de los $10.00 que pidió: es lo más cercano sin pasarse». Enter agrega la cantidad; el límite de 50 kg, 100 m o 50 L del ADR 0028 se aplica a la cantidad que resulte y sigue pidiendo F2.
- **El modo se recuerda por producto en la caja.** Si un producto se agregó por importe, el diálogo abre en importe la próxima vez; si se agregó por cantidad, vuelve a cantidad. Se guarda en el almacenamiento local de la ventana (`pos.amount-entry-products`, hasta 500 productos), no en SQLite: es una preferencia de esta caja, no un dato del negocio, y perderla solo hace que el diálogo abra en cantidad. Un fallo al guardar nunca detiene la venta.
- **El ticket no cambia.** La línea es una línea normal con su cantidad, su precio y su importe; el ticket no lleva el «($10.00)» pedido, porque lo que se vende y se cobra es la cantidad, y el importe pedido no se guarda.

## Consecuencias
- El cliente nunca paga más de lo que pidió; a veces paga uno o dos centavos menos, que en efectivo se redondean igual que siempre.
- Al sumar a una línea que ya existe, el importe de la línea se vuelve a redondear con la cantidad total, así que puede diferir en un centavo de la suma de los dos importes vistos. Es la misma regla de siempre (ADR 0011) y la línea sigue siendo cantidad × precio.
- Los códigos `zero_price` y `amount_too_small` se agregan a TypeScript y a Java; el esquema y los casos nuevos los nombran.
- El modo recordado es de cada caja. Si se instala otra caja o se borra el perfil de la ventana, vuelve a abrir en cantidad.
- Un ajuste del dueño para fijar el modo por producto o global queda para cuando se pida: no hace falta migración para agregarlo después.
