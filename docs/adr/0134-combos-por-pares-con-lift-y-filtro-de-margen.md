# ADR 0134: Combos por pares con lift y filtro de margen mínimo

Estado: Aceptada · Fecha: 2026-12-24 · Concreta F5-04 y F5-06. Se apoya en los ADR 0011 (dinero en enteros), 0110 (productos sin costo), 0116 (análisis de surtido por negocio), 0119 (rol de solo lectura y fuente intercambiable) y 0120 (explicaciones sin precio). Matiza el criterio de F5-06 en `docs/plan/roadmap/fase-5.md` («el núcleo decide, no Python»), como se explica abajo.

## Contexto
RF-082 pide que, cuando dos productos se compran juntos por encima de un umbral, se sugiera un combo. RF-081 y F5-06 piden que ninguna sugerencia rompa el margen mínimo del dueño. En una tlapalería los tickets son cortos (uno a cuatro productos casi siempre) y los combos que el dueño puede armar en el mostrador son de dos piezas: tubo y teflón, martillo y clavos, brocha y thinner.

Tres hechos de los datos condicionan el diseño:
- Los análisis de surtido (ADR 0116) leen ventas **sumadas por producto y día**, que ya no dicen qué productos compartieron un ticket. Hace falta leer líneas por venta.
- Alrededor de **34 % de la venta no tiene costo** (ADR 0110). Un combo con un producto sin costo no tiene margen conocido.
- La caja guarda el precio con IVA, pero el margen se mide sobre el precio **antes de IVA** (`marginBasisPoints` de la caja). Las líneas de venta ya traen el subtotal antes de IVA.

## Opciones
**Algoritmo**
1. **Apriori o FP-Growth sobre conjuntos de cualquier tamaño** (por ejemplo con `mlxtend`). Es la referencia de los libros, pero agrega una dependencia, produce reglas de tres o más productos que en tickets de dos o tres piezas casi nunca llegan al soporte mínimo, y el dueño no arma combos de cuatro cosas.
2. **Co-ocurrencia de pares con soporte, confianza y lift**, en Polars, sin dependencias nuevas. Usa la propiedad de Apriori solo para podar: un producto que aparece en menos tickets que el mínimo no puede formar un par que lo cumpla, así que se descarta antes de cruzar.
3. **Filtrado colaborativo o *embeddings* de productos.** Sirve para recomendar en una tienda en línea con mucho historial; aquí no hay suficientes tickets y el resultado no se puede explicar con dos cifras.

**Dónde se aplica el margen mínimo**
1. **Solo en el núcleo, al aprobar la sugerencia (F5-08).** Es el guardarraíl definitivo, pero hasta entonces el dueño vería combos que nunca podría activar.
2. **En la analítica, antes de mostrar nada, y otra vez en el núcleo al activar.** La analítica no decide precios: calcula el margen actual y hasta cuánto podría bajar el combo; el núcleo vuelve a validar cuando la sugerencia se convierta en regla.

**Producto sin costo**
1. Valuarlo en cero: el margen saldría de 100 % y el combo se vería regalado de utilidad. Prohibido por el ADR 0110.
2. **Dejarlo fuera y contarlo, o listarlo marcado `unknown_cost` cuando el dueño lo pida.**

## Decisiones
- **Pares con lift (opción 2).** Un ticket es una venta cobrada con los productos que conservó después de devoluciones; una venta devuelta completa o abandonada no cuenta, y un producto repetido en el ticket cuenta una vez. Para cada par: tickets con ambos, soporte (tickets con ambos / tickets), confianza A→B y B→A (tickets con ambos / tickets con uno) y lift (soporte / producto de los soportes de cada uno). Las cuentas son enteros; solo estas proporciones son decimales, redondeadas a 4 cifras.
- **Umbrales por omisión:** 180 días, al menos **5 tickets juntos** (la defensa principal contra el ruido), lift de **1.2** o más y confianza de **0.1** o más en alguna dirección. Productos dados de baja o de muestra no se proponen. Todo es configurable por consulta.
- **Reproducible y por negocio.** No hay azar, así que no hace falta semilla: los mismos tickets dan los mismos combos en el mismo orden (lift, tickets juntos, ids). Cada negocio se analiza solo con sus filas y una fila de otro negocio detiene el análisis (`TenantMismatchError`), como en el ADR 0116.
- **Nueva lectura `basket_lines`** con `BASKET_SCHEMA` (negocio, venta, producto, unidad, día, cantidad neta en milésimas y venta antes de IVA en centavos) en `RegisterSqliteSource` y `PostgresSalesSource`, con las mismas reglas de ventas, devoluciones parciales y día que `sold_lines`. La prueba de paridad con Testcontainers la compara entre la caja y el núcleo. Los *marts* de dbt suman por día, así que la rechazan con `SourceError` en lugar de leer un día como si fuera un ticket.
- **Un combo es una unidad de venta de cada producto.** Su precio es lo que el negocio cobró de verdad, antes de IVA, por esas unidades en la ventana (venta / cantidad, redondeado a centavo); su costo es el que la caja usa hoy. El dueño ajusta cantidades y precio al aprobar (F5-08).
- **Filtro de margen en la analítica y otra vez en el núcleo (opción 2).** Margen = (precio − costo) / precio en puntos base, con enteros. El mínimo del dueño llega por consulta (`min_margin_bp`, 1500 = 15 % por omisión, entre 0 y 9000). El precio más bajo permitido es costo / (1 − mínimo) **redondeado hacia arriba al centavo**, así que el límite exacto respeta el mínimo y un centavo menos no. Cada combo trae `margin_status` (`ok`, `below_minimum`, `unknown_cost`), `margin_bp`, `min_price_cents`, `max_discount_cents` y `max_discount_bp` (redondeado hacia abajo). Los `below_minimum` nunca se muestran; los `unknown_cost` se cuentan en `summary.left_out` o se listan marcados con `include_unknown_cost`.
- **La analítica no fija descuentos.** Solo da el margen de maniobra; el precio del combo lo decide el dueño en F5-08 y el núcleo valida el mínimo al activar la regla. Así se mantiene el ADR 0120 (la publicación no lleva precio) y el principio de que el núcleo tiene la última palabra.
- **Las sugerencias de lento movimiento no cambian:** no proponen precio (ADR 0120), así que no pueden romper el margen. Cuando F5-08 proponga una rebaja, usará el mismo `check_margin`.
- **Exposición:** `GET /combos` solo para el dueño y su negocio (el negocio sale del token), y `pos-analytics combos --tenant ... --source ... [--days] [--min-baskets] [--min-confidence] [--min-lift] [--min-margin %] [--include-unknown-cost]`. Sin fuente responde 503 `combos_not_configured`; sin tickets en la ventana, 404 `no_history`.

## Consecuencias
- Positivas: sin dependencias nuevas; cada combo se explica con dos cifras («de cada 10 tickets con tubo, 6 llevan teflón; es 4 veces más que el azar»); ningún combo propuesto rompe el margen y ninguno se valora con costo cero.
- Negativas: no encuentra combos de tres productos; con poca historia (la tienda lleva semanas) habrá pocos pares con 5 tickets; mientras falten costos, muchos combos quedarán como `unknown_cost`.
- Lo que se mide: soporte, confianza y lift por par, y cuántos se quedaron fuera por margen o por costo desconocido.

## Pendiente
- Pantalla de combos en el panel «Análisis» (F5-19) y explicaciones con códigos de razón propios (ADR 0120).
- Guardar el margen mínimo del dueño en el núcleo y que el panel lo envíe, en lugar del 15 % por omisión.
- Validación del mínimo en el núcleo al aprobar (F5-08).
- Medir con los datos reales cuando la analítica tenga su fuente configurada (`ANALYTICS_SOURCE`).
