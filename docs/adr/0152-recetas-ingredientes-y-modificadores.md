# ADR 0152: Recetas, ingredientes y modificadores

Estado: Aceptada · Fecha: 2026-12-25 · Concreta F4-13 y F4-14 y prepara el piloto de la heladería (F4-15). Se apoya en los ADR 0009 (la caja decide sin internet y el núcleo revalida), 0011 (cantidades en milésimas con unidad), 0030 (una venta completada no se edita), 0040 (contratos cerrados y orden de despliegue), 0046 (libro de inventario inmutable), 0106 (venta por paquete), 0141 y 0144 (promociones en caja) y 0148 (controles opcionales por producto).

## Contexto
La heladería de la familia vende crepas, waffles y dorilocos. Una «crepa de fresa» no se compra hecha: se prepara con harina, leche, fresa y crema, y lo que hay que vigilar es la existencia de esos ingredientes. Los waffles y los dorilocos llevan extras que el cliente escoge (Nutella, chamoy, cacahuates) y que cuestan aparte. La tlapalería no usa nada de esto, y sus productos deben venderse exactamente igual que hoy, sin un paso más (RNF-13). Todo debe funcionar sin internet en la caja y respetar el libro de inventario inmutable y las promociones de F3.

## Opciones
**Dónde se configura**
1. En el panel del producto de la caja (F10), como las presentaciones. Una heladería con dos cajas tendría que capturar todo dos veces, y la caja no tiene buscador de ingredientes cómodo.
2. **En el panel web del dueño**, y la caja lo recibe con el producto en el feed. Se captura una vez, con calma, y llega a todas las cajas.

**Cómo viaja a la caja**
1. Un tipo de entidad nuevo en el pull (`product_recipe`). Una caja vieja no lo conoce y su pull se detiene hasta actualizarla.
2. **Campos opcionales en el payload del producto** (`sellable`, `recipe`, `modifierGroups`, siempre juntos). La caja vieja ignora los campos que no conoce y sigue sincronizando.

**Cómo cobran los extras con las promociones**
1. La promoción se aplica a toda la línea, extras incluidos. Un «3 waffles por $100» regalaría los extras.
2. Una línea con extras no recibe promociones. Simple, pero un «2×1 en waffles» dejaría de funcionar justo con lo que más se vende.
3. **La promoción ve solo el precio del producto y los extras se cobran siempre completos.** El evaluador compartido recibe el precio propio del producto; el importe de los extras se suma después, sin descuento.

**Qué baja del inventario**
1. El producto y sus ingredientes. La crepa tendría existencia negativa sin sentido.
2. **Un producto con receta es «hecho al momento»**: no mueve su propia existencia, solo la de sus ingredientes. Un producto sin receta mueve su existencia como hoy, más los ingredientes de sus extras.

## Decisiones
- **Opciones 2, 2, 3 y 2.**
- **Receta por unidad vendida.** Cada renglón dice un ingrediente y su cantidad en milésimas de la unidad del ingrediente (0.080 kg de harina). Una línea de 2 crepas baja el doble. Solo productos **por pieza** llevan receta o extras, para que la cuenta sea exacta (sin redondeo); un ingrediente por pieza va en piezas enteras. Un ingrediente no puede tener receta ni extras propios (no hay recetas anidadas) ni ser el mismo producto. Hasta 30 ingredientes por receta.
- **Ingredientes no vendibles.** `product.sellable` (por omisión `true`). Un producto no vendible no aparece en la búsqueda de la pantalla de venta ni entra por su código; sí aparece en inventario, compras y recepción, porque se compra y se cuenta.
- **Grupos de extras.** Hasta 10 grupos por producto, cada uno con nombre, mínimo y máximo de opciones (0 ≤ mín ≤ máx, máx ≥ 1, máx ≤ número de opciones) y hasta 30 opciones con nombre, precio por unidad en **centavos enteros** (0 permitido) e ingredientes propios. Cada opción se elige una vez por línea; dos waffles con los mismos extras son una línea de 2, con extras distintos son dos líneas.
- **Precio.** El precio unitario de la línea es el del producto más la suma de los extras (`unitPriceE4 = base + Σ priceCents × 100`). La base sigue sus reglas de siempre (lista del club, precio de una venta); los extras no cambian con la lista del club.
- **Promociones (opción 3).** `PromotableLine` lleva `extraE4`: el evaluador ve `unitPriceE4` sin extras, y `baseAmountCents` de la línea es el importe completo (con extras), así el núcleo sigue comprobando `base − descuentos = total`. El núcleo, al revalidar (`SalePromotionCheck`), resta los extras del precio unitario antes de evaluar, igual que la caja.
- **Inventario.** Al guardar la venta pendiente la caja fija los ingredientes de cada línea (receta + extras, sumados por ingrediente) en `sale_line_ingredient`; al completarla los asienta en `stock_movement` como `sale` con origen `sale_line_ingredient`, en la misma transacción. Una línea con receta lleva `made_to_order` y no mueve su producto. Una devolución regresa la parte proporcional de cada ingrediente (`return` con origen `return_line_ingredient`); con piezas enteras la proporción es exacta.
- **Ticket y sincronización.** El ticket imprime cada extra bajo su línea («+ Nutella $15.00»). `sale.completed` manda por línea `madeToOrder`, `modifiers` (opción, grupo, nombre y precio por unidad) e `ingredients` (producto, unidad y milésimas de la línea); `return.registered` manda los `ingredients` regresados por línea. Todo es opcional: una venta de la tlapalería se ve igual que antes.
- **Núcleo (V51).** `product.sellable`; `product_recipe_item`, `product_modifier_group`, `product_modifier_option` y `product_modifier_option_ingredient` (configuración: se reemplazan completas en cada guardado, con auditoría `product.composition_set` y el producto republicado en el feed); `sale_line.made_to_order`, `sale_line_modifier`, `sale_line_ingredient` y `sale_return_line_ingredient` (solo agregar). Todas con `tenant_id` y RLS forzada. La valuación del inventario lee los ingredientes como salidas y regresos, y deja fuera la línea hecha al momento. `GET /products/{id}/composition` para quien lee productos y `PUT` solo para quien cambia precios (el dueño), porque fija precios de extras. Una devolución que regresa más ingrediente del vendido va a cuarentena.
- **Caja (migración local 51).** Las mismas tablas de configuración, que el pull reemplaza por producto, y las de la venta. Al agregar un producto con extras se abre «Extras de …» (teclas 1–9, Enter confirma, `Esc` cancela; el mínimo se exige antes de confirmar). Un producto sin extras entra directo, como hoy.
- **Contratos 0.6.0 → 0.8.0.** Campos opcionales en el pull del producto y en las líneas de `sale.completed` y `return.registered`.
- **Orden de despliegue.** Núcleo con V51 primero (el push es cerrado: un núcleo viejo manda a cuarentena líneas con `modifiers`, `ingredients` o `madeToOrder`), después la caja con la migración local 51, y hasta entonces el dueño captura recetas y extras en el panel. Una caja vieja sigue sincronizando: ignora los campos nuevos del producto y vende sin extras.

## Consecuencias
- La tlapalería no ve ningún cambio: sin receta ni extras, la línea, el ticket y la sincronización son idénticos.
- La existencia de la crepa ya no tiene sentido y no se mueve; la de sus ingredientes sí, incluso sin internet.
- Pendientes: recetas por kilo (helado a granel), subrecetas (una base de crepa usada en varias), varias unidades de la misma opción (doble Nutella), el costo de la receta en el margen del panel y la merma de preparación.
