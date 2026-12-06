# ADR 0087: El comparador de proveedores muestra cada costo con y sin IVA y se lee como gráfica

Estado: Aceptada · Fecha: 2026-12-05 · Concreta E1-65. Se apoya en los ADR 0011 (dinero en enteros), 0060 (tablero y sus gráficas), 0061 (diseño de la caja), 0068 (listas de precios y comparador) y 0079 (productos equivalentes).

## Contexto
El dueño dijo: «Que en el panel de comparación de precios me muestre los precios tanto con IVA y sin IVA (principalmente con IVA) de los productos a comparar y también darle una mejor visualización a los datos que ahí me muestra, que sea más intuitiva y gráfica la comparación».

Hasta hoy «Comparar precios» (E1-52) mostraba una tabla por producto con el costo por unidad **antes de IVA**, el más barato en verde y el más caro en rojo. Al importar una lista (E1-51) el dueño decía si sus costos traían IVA; si decía que sí, la caja le quitaba siempre 16 % y guardaba el costo antes de IVA en `supplier_catalog_item.list_cost_e6`. La elección se recordaba por proveedor en `supplier_price_list_settings`, pero el renglón de la lista no la guardaba. Eso deja dos huecos: un producto con tasa 0 % o exento, comprado en una lista «con IVA», salía con 16 % de menos; y el comparador no tenía cómo decir si una lista venía con o sin IVA. Además el dueño piensa en lo que paga, que es con IVA, y la tabla no le decía si conviene cambiar de proveedor frente a lo que le cuesta hoy.

## Decisiones

**Cada artículo guarda la base de IVA de su lista.** La migración local 28 agrega `supplier_catalog_item.costs_include_vat` (0 o 1) y la rellena con la elección que el dueño ya había hecho para ese proveedor (sin elección, «sin IVA», que era lo que E1-51 proponía). `list_cost_e6` no cambia de significado, así que los pedidos, las pruebas y las lecturas de E1-51 siguen igual. Importar sigue preguntando «¿Los costos del archivo incluyen IVA?» con la última respuesta del proveedor por omisión; la opción ya no dice «le quito el 16 %», y el resumen de la lista dice «costos con IVA» o «sin IVA». Si el dueño se equivocó, vuelve a importar: no se agrega un botón para cambiar la base de una lista ya importada, porque reimportar ya reemplaza todo en una transacción con su bitácora.

**El IVA sale de la tasa del producto ligado, con enteros.** `listCostsE6` en `shared/supplier-catalog.ts` convierte en los dos sentidos con `costWithTaxE6` y `costWithoutTaxE6` de `shared/pricing.ts` (redondeo a la mitad hacia arriba, `BigInt`):
- lista **sin IVA**: el costo antes de IVA es el guardado y el costo con IVA le suma la tasa del producto;
- lista **con IVA**: primero se recupera lo que la lista decía (el guardado más 16 %, que fue lo que se le quitó al importar) y ese es el costo con IVA; el costo antes de IVA le quita la tasa del producto.

Un artículo sin producto usa 16 %. Así un producto exento comprado en una lista con IVA cuesta lo que dice la lista en ambas columnas. Recuperar lo que decía la lista puede diferir en una millonésima de peso por el redondeo de E1-51, que nunca llega a los centavos que se muestran. Los pedidos en borrador siguen guardando el costo **antes de IVA** (ahora a la tasa correcta del producto), porque así los guarda el pedido al proveedor.

**El comparador ordena y compara con IVA.** `CatalogItem` gana `baseUnitCostWithVatE6`, `costsIncludeVat`, `taxRate`, `productUnitPriceE4` y `productCostE6` (el costo que el dueño tecleó, si no el último recibido, igual que el margen de E1-39). El grupo gana el precio de venta y el costo de hoy con y sin IVA. Cada opción dice la diferencia contra el más barato (con IVA, en pesos y porcentaje), contra el costo de hoy, y el margen a precio de venta de hoy con `marginBasisPoints`. El carrito, los totales, el ahorro y el gasto por proveedor del PDF son con IVA y dicen debajo la cifra sin IVA.

**La vista es una gráfica por producto.** Arriba, tres indicadores con el estilo `kpi` del tablero: productos comparados (y cuántos salen más baratos con otro proveedor), ahorro posible por unidad con IVA frente al costo de hoy, y el proveedor que es el más barato en más productos. Debajo, filtros: ordenar por «Mayor ahorro» (ahorro contra hoy y luego la distancia entre el más barato y el más caro) o por nombre, un proveedor y «Solo donde conviene cambiar». Cada producto es una tarjeta con una barra horizontal por proveedor, del ancho de su costo con IVA; el más barato es verde y dice «Más barato» en palabras, el más caro rojo, y una raya oscura marca el costo de hoy. Las barras son `span` con ancho en porcentaje sobre los mismos tokens de color (`--good`, `--danger`, `--ink`), no una librería: la caja no tiene librería de gráficas (las del tablero son SVG a mano, ADR 0060) y una barra horizontal no necesita ejes. Cada renglón dice además el costo con IVA grande y sin IVA chico, la diferencia contra el más barato y contra hoy, el margen, la fecha de la lista con «Lista vieja» si pasa de 90 días, y si la lista es con o sin IVA.

**Accesible por teclado y lector de pantalla.** Cada tarjeta es una tabla con encabezados de renglón, así que el lector la recorre proveedor por proveedor y lee todos los números; la barra es decorativa (`aria-hidden`). El color nunca va solo: «Más barato», «Lista vieja» y «Conviene cambiar a…» están escritos. Los filtros son `select` y casilla nativos.

## Alternativas descartadas
- **Guardar también el costo tal como venía en la lista.** Más exacto por una millonésima, pero obliga a otra columna y a reescribir el importador y sus pruebas; la base por renglón basta para reconstruirlo.
- **Quitar siempre 16 % como antes.** Es incorrecto para productos exentos o al 0 %, que la tlapalería sí compra (semillas, algunos fertilizantes).
- **Una librería de gráficas (Recharts, Chart.js).** Pesa, no sigue los tokens de apariencia del dueño sin trabajo extra y no aporta nada para barras horizontales simples.
- **Un botón para cambiar la base de IVA de una lista ya importada.** Es otro canal solo para el dueño con su bitácora, y reimportar ya lo resuelve.

## Consecuencias
- El dueño ve primero lo que paga y, en una línea, si le conviene cambiar de proveedor y cuánto ahorra por pieza.
- Un producto mal capturado con tasa 0 % se ve igual con y sin IVA: es una pista para corregir su tasa.
- Sin costo de hoy (producto sin costo tecleado ni recibido) no hay «contra tu costo» ni ahorro: el producto se ordena por la distancia entre proveedores.
- Las listas importadas antes de la migración toman la elección del proveedor; si el dueño había cambiado de respuesta entre una importación y otra, solo cuenta la última, que es la de la lista vigente.
