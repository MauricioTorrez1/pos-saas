# ADR 0113: Vincular los productos que ya existen con las listas de los proveedores

Estado: Aceptada · Fecha: 2026-12-16 · Concreta E1-79. Se apoya en los ADR 0011 (escalas del dinero), 0058 (editar un producto), 0068 (listas de precios de proveedores), 0084 (productos dados de baja liberan sus códigos), 0088 (alta de producto vinculada a la lista del proveedor) y 0105 (actualizar la caja sin perder datos).

## Contexto
E1-66 (ADR 0088) pregunta «¿Vincularlo?» solo cuando se da de alta un producto **nuevo** con un código que trae una lista. El dueño pidió: «Si ya hay productos registrados en la caja pero sin vincularse a códigos de productos en los diferentes catálogos, al momento de colocar el código en el menú del producto F10 hacer la vinculación también (no solo al crear productos nuevos) y […] hacer posible la vinculación automáticamente de esos productos ya existentes y registrados pero sin vinculación (porque no existía todavía esa opción) con esta nueva versión».

Hoy la importación de una lista ya liga sus artículos a los productos que existen en ese momento (por el código del proveedor guardado, o porque el código de barras o el código del proveedor es un código del producto), pero esa liga **no** le pone costo al producto. Quedan sin vincular: los productos creados después de importar la lista (con E1-42, antes de E1-66, o con «No» a la pregunta de E1-66), los códigos agregados después en F10 y las listas que se importaron antes de que la caja guardara el código de barras de la lista (migración 29).

## Decisiones

**F10 pregunta lo mismo que el alta.** En el panel del producto, cada código que se **agrega** (o se corrige, que es quitar uno y agregar otro) se busca una vez en las listas, con la misma búsqueda de E1-66 (`supplier-catalog:code-matches`: código del proveedor sin distinguir mayúsculas o código de barras de la lista, solo proveedores activos y solo artículos que ningún producto a la venta tiene). Los códigos que el producto ya tenía al abrirlo no se preguntan: para esos está la revisión de abajo. La pregunta es el mismo `CatalogMatchDialog`, y la lógica de buscar cada código una sola vez sale de `NewProductDialog` a un gancho común (`useCatalogOffer`) que usan los dos diálogos. «Sí» llena el costo (sin tocar el nombre, que en F10 nunca está vacío) y muestra «Vinculado con …» con «Quitar vínculo»; **nada se guarda hasta F2**. Al guardar, `updateProduct` lleva `catalogItemId`: el servicio vuelve a leer el artículo y, en la misma transacción del cambio, lo liga con origen `supplier_code`, le da al producto el código del proveedor con su costo y lo anota en la bitácora; si la lista cambió, contesta `catalog_item_gone` y no escribe nada, igual que el alta. Guardar solo el vínculo, sin otro cambio, también cuenta como cambio.

**Una pantalla de revisión para los productos que ya existen.** «Vincular productos» (F8) en la pantalla de proveedores lista cada producto **a la venta** que tiene un código (código de barras o código interno, la misma tabla `product_barcode`) igual, **exacto**, al código del proveedor o al código de barras de un artículo libre de una lista. Cada fila muestra el producto, su código, su costo de hoy con IVA, el costo de la lista con el IVA del producto y la diferencia en pesos y en porcentaje, para que el dueño vea qué cambia antes de aplicarlo. Por fila: «Vincular» o «No vincular»; arriba, «Vincular todos» (F2). La búsqueda por nombre parecido sigue siendo de E1-63 (productos equivalentes) y no entra aquí.

**Los casos dudosos no se resuelven solos.**
- *El mismo código en varias listas* (o dos artículos de la misma lista): la fila muestra las opciones y **ninguna viene elegida**. «Vincular todos» se la salta hasta que el dueño elija una; solo se vincula la elegida.
- *Producto que ya tiene proveedor* (un artículo ligado o un código de proveedor capturado a mano en E1-44): se vincula también, porque un producto puede tener varios proveedores, pero la casilla «Usar el costo de la lista» viene **apagada**: su costo ya viene de un proveedor y no se reemplaza sin que el dueño lo marque. En los demás viene prendida.
- *Artículo de un producto dado de baja*: se ofrece, como en E1-66 (sus códigos quedaron libres, ADR 0084).

**«Vincular todos» confirma antes.** Dice cuántos productos se vinculan, a cuántos les cambia el costo y cuántos se quedan esperando a que el dueño elija una lista. Así ningún costo se sobrescribe en silencio.

**Cada vínculo, una transacción.** `ProductService.linkToCatalogItem` vuelve a leer el artículo (que siga libre y su proveedor activo) y el producto (que siga a la venta); si ya no, esa fila se cuenta como «ya no se pudo» y las demás siguen. En la transacción: si el costo cambia, el producto lo guarda (sube su revisión, la bitácora anota `product.update` con el costo anterior y el nuevo, y el cambio sale a la nube como `product.updated`), y el artículo se liga como en el alta. El costo es `baseUnitCostE6`: costo de la presentación sin IVA entre sus piezas, en millonésimas de peso, con enteros (ADR 0011).

**«No vincular» se recuerda.** Una tabla nueva, `supplier_catalog_link_dismissal`, guarda el producto con el proveedor y el **código del proveedor** (no el id del artículo, que cambia con cada lista que se importa). Esa pareja ya no vuelve a salir en la revisión, y la importación tampoco la vuelve a ligar sola por coincidencia de código cuando llega la siguiente lista: un «No» del dueño pesa más que una coincidencia de código. Una liga a mano («Lista de precios») o por el código de proveedor guardado sí sigue ganando, porque es una decisión explícita. El rechazo no va a la bitácora: no cambió nada, igual que el «No» de E1-66.

**Búsqueda por separado del código del proveedor y del código de barras.** Con un `OR` en la unión, SQLite busca el código en la llave binaria de `product_barcode` y deja de comparar sin mayúsculas el código del proveedor (un producto con «cj-10» no encontraba «CJ-10»). La consulta hace dos búsquedas, cada una con su índice, y las une.

**Se ofrece una vez después de actualizar.** Al entrar el dueño, si hay productos por revisar y la caja nunca lo ofreció, sale un aviso informativo: «N productos de tu catálogo tienen el código de una lista de proveedor y no están vinculados», con «Revisar» y «Ahora no». Cualquiera de los dos lo marca como ofrecido (`register_setting`, `catalog_link_review_offered_at`) y no vuelve a salir; la pantalla sigue en «Pedido a proveedor → Proveedores → Vincular productos». La cajera no ve el aviso ni la pantalla: los costos son del dueño (ADR 0068).

**Ninguna migración vincula.** La migración local 40 solo crea la tabla vacía de rechazos. Vincular cambia costos, así que lo confirma el dueño en la pantalla; la lista de candidatos se calcula al abrirla con los índices por código y por código de barras de la migración 29, sin precalcular nada.

## Alternativas descartadas
- **Vincular todo al actualizar, en una migración.** Cambiaría costos sin que el dueño los vea, y no sabría qué hacer con un código que está en dos listas.
- **Preguntar en F10 también por los códigos que el producto ya tenía, cada vez que se abre.** Saldría la misma pregunta en cada consulta; la revisión los junta todos en una pantalla.
- **Guardar el rechazo por id de artículo.** Cada importación reemplaza los artículos con ids nuevos, y lo rechazado volvería a salir.
- **Elegir la lista más barata cuando el código está en varias.** El código de barras repetido puede ser otro producto, y el más barato no siempre es al que se le compra; el dueño elige.

## Consecuencias
- Volver a importar una lista ya ligaba, y sigue ligando, los productos cuyo código coincide, pero sin ponerles costo (como antes de E1-79). Por eso conviene revisar antes de reimportar: lo que la importación liga ya no sale en la revisión, y su costo se compara en «Comparar precios».
- Una tienda que ya tenía su catálogo y sus listas vincula en una pantalla, viendo cada costo, todo lo que coincide por código; queda listo para «Pedir más», «Comparar precios» y el día de pedido.
- Las listas importadas antes de la caja 0.2.18 no traen el código de barras guardado: esas coinciden solo por el código del proveedor hasta que se vuelvan a importar.
- La revisión no se vuelve a ofrecer sola; si llegan listas nuevas, el dueño la abre desde «Proveedores».
