# ADR 0109: Venta por kilo o por pieza de un mismo producto

Estado: Aceptada · Fecha: 2026-12-16 · Concreta E1-75. Extiende el ADR 0106 (presentaciones) y se apoya en los ADR 0011 (dinero y cantidades en enteros), 0102 (`25*`) y 0105 (actualizar sin perder datos).

## Contexto
El dueño preguntó: «algunos clavos de concreto y de madera se venden por kilo o por pieza, ¿qué opción puedo agregar para cobrar de ambas formas?». El proveedor vende y cuesta esos clavos por kilo, así que la existencia debe seguir en kilos; pero en el mostrador un cliente pide «25 clavos» y se le cobra por pieza, con un precio por pieza que no siempre es el peso × el precio del kilo.

## Decisiones
- **La pieza es una presentación más pequeña que la unidad.** El producto sigue en kilos. En F10, en «Presentaciones», se agrega «Pieza» con lo que pesa una (por ejemplo 0.012 kg) y su precio propio con IVA opcional. Para lo medido (kilo, metro, litro) una presentación puede traer menos de una unidad; para lo que ya va por pieza siguen siendo piezas enteras de 2 o más (ADR 0106). No hace falta una columna ni una migración nueva: `product_packaging.units_milli` y `sale_line.packaging_units_milli` ya aceptan 12 milésimas, y «es una fracción» se deduce de la unidad del producto y del tamaño (`isFractionalPackaging`).
- **Calibrar pesando varias piezas.** En el formulario de una presentación de un producto medido aparece «Calibrar: pesa varias piezas»: piezas que pesaste y lo que pesaron. La caja calcula `redondear_mitad_arriba(peso_milésimas / piezas)` (100 clavos que pesan 1.2 kg → 0.012 kg), llena las unidades y pone «Pieza» si el nombre está vacío. Si el redondeo al gramo mueve el peso de una pieza más de 5 % (por ejemplo 3.5 g → 4 g), avisa que la existencia por pieza será aproximada; si una pieza pesa menos de medio gramo, pide pesar más piezas o venderlo por kilo. Pesar muchas piezas juntas reduce el error.
- **Al vender se elige kilo o pieza.** «¿Cómo se vende …?» ofrece «Kilo» (el diálogo de peso de siempre, con importe por F3) y «Pieza (0.012 kg) · $1.00». Elegir la pieza abre «¿Cuántas de …? (Pieza)», que solo acepta enteros y muestra el importe; `25*` antes del código agrega 25 piezas sin preguntar. Un código de barras propio de la pieza también pregunta cuántas.
- **La línea sigue en kilos.** 25 piezas de 0.012 kg son una línea de 0.300 kg al precio por kilo que reparte el de la pieza: `redondear_mitad_arriba(100 × 100 000 / 12)` = $83.3333 el kilo, y 0.300 kg × $83.3333 = $25.00. Es la misma regla de dinero del ADR 0106 (`packageUnitPriceE4`), en enteros; el proceso principal la vuelve a calcular y rechaza una parte de pieza. Así el inventario baja 0.300 kg y las devoluciones (que regresan kilos, con el permiso del dueño para lo medido), el corte, F11, los reportes y la sincronización no cambian.
- **Lo que se ve.** La venta muestra «25 × Pieza (0.300 kg)» y, debajo del precio por kilo, «c/u $1.00». El ticket imprime el nombre del producto y debajo «25 × Pieza a $1.00 (0.300 kg)»; sin precios unitarios, «25 × Pieza (0.300 kg) Clavo …». El precio de una pieza en el ticket es `redondear_mitad_arriba(precio_kilo_e4 × 12 / 1000)`, en la escala e4.
- **Sin precio propio** la pieza cuesta su peso al precio del kilo (y toma la lista del club, como un paquete sin precio).

## Consecuencias
- Un mismo producto se vende por kilo o por pieza sin duplicar el catálogo ni la existencia.
- La existencia en piezas es aproximada: un clavo real no pesa exactamente lo calibrado. El inventario se sigue contando por peso.
- Las bases de la tienda se actualizan sin migración; una venta pasada conserva nombre y peso de la pieza que vendió.

## Diferencia con lo propuesto
La tarea proponía que el ticket dijera «25 pza (0.300 kg)». Se usa el nombre de la presentación («25 × Pieza») porque el mismo mecanismo sirve para «Cuarto de kilo» con precio propio, que sería falso imprimir como «pza», y porque deducirlo del tamaño evita una columna nueva y una migración.

## Alternativas descartadas
- **Un producto aparte «Clavo por pieza»:** dos existencias del mismo clavo que nunca cuadran.
- **Guardar el peso de la pieza con más decimales (microgramos):** la cantidad de la línea dejaría de ser 25 × peso exacto en milésimas, y el inventario y la regla de paquetes enteros tendrían que redondear en cada venta. El aviso de la calibración cubre el caso de piezas muy ligeras.
- **Cambiar la unidad base a pieza:** el costo y las compras del proveedor son por kilo.
