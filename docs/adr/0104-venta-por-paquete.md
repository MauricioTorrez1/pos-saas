# ADR 0104: Venta por paquete, caja o bolsa de un mismo producto

Estado: Aceptada · Fecha: 2026-12-10 · Concreta E1-71. Se apoya en los ADR 0011 (dinero y cantidades en enteros), 0058 (panel del producto), 0101 (listas de precios del club) y 0102 (`12*`).

## Contexto
El dueño pidió: «opción dentro del panel de producto para agregar también venta por paquete/caja/kit y de cuántas unidades se conforma (por ejemplo, en vez de agregar 100 pijas 1x1 escoger 1 paquete de 100)». Las pijas, los taquetes y los clavos se venden sueltos y en paquete, a veces con un precio de paquete menor que la suma de las piezas, y el paquete puede traer su propio código de barras.

## Decisiones
- **Presentaciones en el panel (F10).** Cada producto activo puede tener hasta 10 presentaciones: nombre (1 a 40 caracteres), unidades que trae (más de una; piezas enteras, lo medido con decimales), código de barras propio opcional y precio propio con IVA opcional. Sin precio propio, el paquete cuesta sus unidades al precio del producto. Guardarlas es del dueño; una cajera escribe el PIN del dueño, y cada cambio queda en la bitácora (`product.packaging_added`, `_changed`, `_removed`, y `product.packaging_denied` si se niega). La migración local 37 crea `product_packaging` (índice único parcial en el código) y dos columnas en `sale_line`.
- **El código del paquete es un código más del catálogo.** No puede repetir el de otro producto ni el de otra presentación (la misma revisión de códigos de E1-43 lo busca en las dos tablas). Escanearlo agrega el paquete directo.
- **Elegir al agregar.** Un producto con presentaciones, escaneado por su código, por código escrito o por nombre, abre «¿Cómo se vende …?» con «Pieza» y cada presentación con su precio; `1`–`9`, flechas y Enter o un clic eligen, `Esc` cancela. Las teclas que llegan en ráfaga de lector (menos de 50 ms entre ellas) se ignoran, para que el siguiente escaneo no elija por accidente. `3*` (ADR 0102) con un paquete agrega 3 paquetes; deben ser paquetes enteros.
- **La línea sigue en la unidad base.** La línea guarda la cantidad en piezas (100 000 milésimas por paquete de 100) y un precio por pieza; el paquete es una etiqueta: «1 paquete de 100 (100 pza)», o «3 × Paquete de 100 (300 pza)». Así el inventario baja 100 piezas por paquete y devoluciones, corte, «Resumen» (F11), reportes y sincronización no cambian: ven una línea de 100 piezas. `+` y `−` suben o bajan un paquete, y la cantidad de la línea solo acepta paquetes enteros. Una línea del producto suelto y otra del paquete son líneas distintas.
- **El precio del paquete se reparte en la pieza.** Con precio propio, el precio por pieza es `redondear_mitad_arriba(precio_centavos × 100 000 / unidades_milésimas)` en la escala e4, y la línea cobra cantidad × precio como cualquier otra. Ejemplos: $45 por 100 → $0.45 la pieza y $45.00; 3 por $49.99 → $16.6633 y vuelve a dar $49.99. Si el redondeo no regresa exacto al precio escrito, el panel dice lo que se cobrará de verdad. La regla vive en `@pos/money` (`packageUnitPriceE4`) y en el núcleo (`PackagePrice.unitPrice`), con casos compartidos en `packages/contracts/cases/package-price.json`.
- **El proceso principal pone el precio.** La pantalla solo manda `packagingId` con la línea; el proceso principal busca la presentación, revisa que la cantidad sean paquetes enteros y calcula el precio. Si la presentación ya no existe responde `catalog_changed`, como con un producto cambiado.
- **Lo que no aplica a un paquete con precio propio:** el precio de las listas del club (ADR 0101), porque el paquete ya es un precio especial; el precio para una sola venta (F7) en una línea de paquete; y apartar una venta con paquetes (el apartado guarda solo piezas y se apartaría a otro precio). Un paquete sin precio propio sí toma la lista del club.
- **Lo que guarda la venta.** `sale_line` guarda el nombre y las unidades del paquete al momento de vender; el ticket dice «Pija 1x1 (1 paquete de 100)». Una venta pasada no cambia si después se modifica o elimina la presentación. El envío al núcleo no cambia: viaja la línea en piezas.

## Consecuencias
- Vender 100 pijas es un escaneo. El inventario, las devoluciones (que devuelven piezas), el corte y los reportes no necesitaron cambios.
- Las presentaciones son un ajuste local de la caja, como las listas del club: todavía no viajan al núcleo. Sincronizarlas es trabajo pendiente para cuando haya más de una caja.
- **Fuera de alcance: kits de productos distintos** (por ejemplo «kit de baño» con un tubo, un codo y un pegamento). Necesitan bajar el inventario de varios productos con una línea y repartir el precio entre ellos; quedan como tarea futura.

## Alternativas descartadas
- **Un producto aparte por paquete** («Pija 1x1 paquete de 100»): duplica el catálogo y el inventario, y obliga a «abrir» paquetes con ajustes.
- **Guardar la línea en paquetes con su propio precio:** cada pantalla que suma piezas (inventario, devoluciones, corte, F11, sincronización) tendría que convertir, y el núcleo tendría que conocer las presentaciones.
- **Preguntar la cantidad de piezas en lugar del paquete:** no ayuda cuando el paquete tiene precio propio.
