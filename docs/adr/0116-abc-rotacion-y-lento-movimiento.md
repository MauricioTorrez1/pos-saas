# ADR 0116: ABC, XYZ, rotación y productos de lento movimiento

Estado: Aceptada · Fecha: 2026-12-19 · Concreta F5-11 y F5-03. Se apoya en los ADR 0003 y 0031 (el inventario es un libro inmutable), 0011 (dinero y cantidades en enteros), 0042 (el núcleo valida los tokens), 0084 (productos dados de baja), 0110 (productos sin costo) y 0114 (fuente intercambiable y aislamiento por negocio).

## Contexto
El dueño necesita saber qué productos sostienen la tienda, cuáles se venden parejo y dónde está el dinero parado en mercancía que no sale. Son dos tareas que leen los mismos datos de un negocio: el catálogo con su costo, el libro de movimientos de inventario y las ventas.

Igual que en F5-10, la caja todavía no sincroniza con la nube, así que la única fuente real es una copia de `pos.db`. Dos hechos de esa copia condicionan el diseño:
- La tienda tiene **30 días de historia** (del 12 de noviembre al 11 de diciembre de 2026): el catálogo se importó con su existencia inicial ese día.
- **1,229 de los 1,627 productos** que se vendieron o tienen existencia no tienen costo (ni capturado ni en el libro), y explican el **33.6 % de la venta**.

## Decisiones

### Datos y aislamiento
- `RegisterSqliteSource` (ADR 0114) suma tres lecturas, todas filtradas por `tenant_id` en la consulta y en solo lectura: `products` (catálogo con costo y día de alta), `stock_movements` (libro por producto y día local) y `sold_lines` (ventas netas por producto y día con su venta **antes de IVA**). `FrameInventorySource` hace lo mismo con *DataFrames* de Polars para las pruebas y el futuro adaptador de dbt.
- `load_inventory` **se detiene** (`TenantMismatchError`) si cualquiera de las tres trae una fila de otro negocio: defensa en profundidad, como en el pronóstico.
- La **existencia nunca se lee de una columna**: es la suma del libro hasta el día anterior a la corrida.
- El **costo** es el que usa la caja en sus reportes (E1-76): el capturado por el dueño, si no, el último costo del libro. Sin ninguno, el costo queda **nulo** y el producto lleva la marca `missing_cost`; **nunca vale cero**.
- Cuentan las mismas ventas que en el pronóstico: cobradas, sin las canceladas por devolución completa y restando las devoluciones parciales. La venta devuelta en parte resta la parte proporcional del subtotal de su línea, redondeada a medio centavo hacia arriba con enteros.
- **Día de alta** de un producto: el más antiguo entre su `product.create` en la bitácora, su primer movimiento y su primera venta. Los productos importados nacen con su saldo inicial.
- Los productos de muestra (`is_sample`) nunca cuentan.

### Ventana
- La ventana son los `days` días antes del día de la corrida (`as_of`, que no entra), **pero nunca empieza antes de la historia del negocio**. Contar como cero los días en que la caja no existía inventaría ventas en cero e inventario en cero.

### ABC por aporte (Pareto)
- **Métrica**: utilidad bruta (venta antes de IVA menos costo de lo vendido) por omisión; venta (`revenue`) como alternativa.
- Los productos se ordenan de mayor a menor. Un producto es **A mientras lo acumulado antes de él sea menor que el 80 %**, así que el que cruza la línea todavía es A; **B** hasta el 95 % (el siguiente 15 %); el resto es **C**. Los cortes son configurables en puntos base y la comparación es entera (`acumulado × 10 000 < corte × total`).
- **Empates**: productos con la misma métrica comparten la mejor clase que alcanzó cualquiera de ellos; un empate nunca se parte.
- Utilidad de cero o negativa, o sin ventas: **C**. Sin costo, con la métrica de utilidad: **sin clase** (`unclassified`) y con su venta reportada en `cost_coverage`.
- Entran los productos que vendieron en la ventana más los activos con existencia; un producto dado de baja que vendió sí cuenta, con la marca `discontinued`.

### XYZ por variabilidad
- Coeficiente de variación (desviación estándar poblacional entre la media) de las ventas **por semana completa** de lunes a domingo dentro de la ventana, con las semanas sin venta en cero.
- **X** hasta 0.5, **Y** hasta 1.0, **Z** arriba. Con menos de **4 semanas completas** no se calcula y el resumen dice `insufficient_history`. Un producto sin ventas en esas semanas no tiene clase.

### Rotación
- **Rotación = costo de lo vendido ÷ valor del inventario promedio**; **días de inventario = valor promedio × días ÷ costo de lo vendido**.
- El inventario promedio es el promedio de la existencia al final de cada día de la ventana, calculado sin armar cada día: un movimiento anterior pesa todos los días y uno dentro de la ventana pesa desde su día hasta el final. Un promedio negativo vale cero y la existencia negativa se marca `negative_stock`.
- Sin inventario promedio, la rotación es **nula, nunca infinita**; sin costo de lo vendido, los días de inventario son nulos. La rotación de la tienda solo suma productos con costo.

### Lento movimiento
- Un producto es lento si **tiene existencia** y **no se vendió en N días** (60, 90 y 180 por omisión, configurables). Entra en la ventana más larga que cumple, siempre que la caja lo conozca desde hace al menos esos días.
- **Se excluyen**: los dados de baja (E1-62), que se cuentan como `discontinued`; los que nunca se vendieron pero se conocen desde hace menos que la ventana más corta, que se cuentan como `too_new`, porque su silencio todavía no prueba nada; las muestras y los agotados.
- **Orden**: dinero parado (existencia × costo, en centavos) de mayor a menor. Sin costo, el monto es nulo, la fila lleva `missing_cost` y va al final.
- **Cada fila trae su razón y sus cifras**: `reason_code` (`never_sold` o `no_sale_in_window`), ventana, existencia, costo unitario, dinero parado, último día de venta, días desde la venta, día de alta y días conocido. F5-07 (explicación con Claude) solo redactará con esas cifras y no tendrá que inventar ninguna.

### Dinero y cantidades
- Centavos enteros; costos unitarios en millonésimas de peso (`unit_cost_e6`); cantidades en milésimas (`*_milli`), con su texto de tres decimales en la salida. Cantidad × costo se calcula en enteros de 128 bits y se redondea a medio centavo hacia arriba. Solo los porcentajes, el coeficiente de variación y la rotación son decimales.

### Entradas
- `pos-analytics abc --tenant <id> --source <pos.db> [--metric gross_profit|revenue] [--days 90] [--a-share 80] [--b-share 15] [--as-of AAAA-MM-DD]` y `pos-analytics slow-movers --tenant <id> --source <pos.db> [--windows 60,90,180] [--as-of ...]`, con salida JSON.
- `GET /abc-classification` y `GET /slow-movers`: solo el dueño; el negocio sale de la respuesta del núcleo sobre su token, **nunca de la petición**. Leen la base nombrada en `ANALYTICS_REGISTER_DB`; sin ella responden 503, y un negocio sin historia recibe 404. Devuelven a lo más 5,000 filas.

## Consecuencias
- Con la copia real (corrida del 12 de diciembre, ventana de 30 días): por utilidad, **133 A, 83 B, 182 C y 1,229 sin clase** por falta de costo; por venta, 200 A, 132 B y 1,295 C. La rotación de los productos con costo es **0.39 en 30 días (78 días de inventario)**. XYZ todavía no se calcula: hay 3 semanas completas.
- Con las ventanas de 60, 90 y 180 días **no hay lentos todavía**: la tienda tiene 30 días de historia y 1,174 productos con existencia que no se han vendido quedan como `too_new`. Con ventanas de prueba de 14, 21 y 28 días saldrían 1,266, la mayoría sin costo.
- Capturar costos (ADR 0110) es lo que más mejora estos reportes: hoy un tercio de la venta no se puede clasificar por utilidad.
- El costo de lo vendido usa el costo **de hoy**, no el del día de cada venta: el libro no guarda el costo en las salidas por venta. Cuando lo guarde, el cálculo cambiará en un solo lugar.

## Más adelante, no ahora
- Mostrar ABC y lentos en el panel del dueño, y la explicación y propuesta de liquidación con Claude (F5-07).
- Cruzar ABC con XYZ para sugerir niveles de reorden, junto con el pronóstico (F5-10).
- Un adaptador sobre los *marts* de dbt (F5-01 y F5-02) cuando la caja sincronice.

## Alternativas descartadas
- **Valor cero para el producto sin costo**: lo volvería C o le daría margen del 100 % sin avisar.
- **Cortes por número de productos (20 % A, 30 % B)**: no dice cuánto aporta cada clase, que es lo que el dueño pregunta.
- **Inventario promedio como (inicial + final) ÷ 2**: con una sola compra grande a mitad de la ventana cambia mucho; el promedio diario sigue los días que la mercancía estuvo de verdad.
- **Lento por baja venta (pocas piezas)**: mezcla productos caros de venta rara con mercancía parada; el criterio de días sin venta y el dinero parado es el que se puede explicar con cifras.
