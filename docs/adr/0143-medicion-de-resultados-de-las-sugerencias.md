# ADR 0143: Medición de resultados de pronósticos, combos y promociones

Estado: Aceptada · Fecha: 2026-12-25 · Concreta F5-09. Se apoya en los ADR 0114 (pronóstico por negocio), 0119 (fuente intercambiable `ANALYTICS_SOURCE`), 0124 (reentrenamiento semanal), 0134 y 0136 (combos y margen mínimo), 0139 (conjunto fijo de evaluación) y 0141 (reglas de promoción).

## Contexto
El servicio de analítica ya sugiere: pronostica la demanda de cada semana, propone combos y pronto la caja cobrará promociones (F3-13 y F3-14, en paralelo). Nadie mide después si la sugerencia acertó. **F5-09** pide comparar lo esperado con lo ocurrido, por negocio: si el pronóstico mejora con el tiempo, si el combo siguió vendiéndose junto y si la promoción vendió más sin regalar el margen.

El conjunto fijo de F5-15 (ADR 0139) dice si el **código** empeora con datos sintéticos; esto es distinto: mide las sugerencias **reales** de cada negocio con sus ventas reales.

## Opciones
**Dónde vive lo que se sugirió**
1. Una tabla nueva de sugerencias en el núcleo o en la analítica. Duplica lo que ya existe y obliga a escribir desde un servicio que hoy solo lee.
2. **Reconstruir lo sugerido con lo que ya se guarda.** Cada entrenamiento publica su `forecast.json` en una carpeta por versión que nunca se borra (ADR 0114): esa es la historia. Los combos son deterministas: el mismo `as_of` y los mismos umbrales dan los mismos pares, así que basta saber el día en que se pidieron.

**Contra qué se compara el pronóstico**
1. Solo el WAPE: no dice si un 40 % es bueno o malo para una ferretería con ventas escasas.
2. **WAPE y MAE contra el pronóstico ingenuo** (repetir la última semana que vio el modelo), el mismo patrón del conjunto fijo: `wape_vs_naive` bajo 1 significa que el pronóstico aportó.

**Efecto de una promoción**
1. Antes y después del mismo producto: confunde la promoción con una buena quincena de toda la tienda.
2. **Diferencia en diferencias sencilla:** el cambio de los productos promovidos contra el periodo previo de la misma duración, corregido por el cambio del resto de la tienda en esos mismos días.
3. Un modelo causal (control sintético, regresión): demasiado para la cantidad de datos de una tienda y difícil de explicar al dueño.

## Decisiones
- **Pronósticos (opción 2 y WAPE contra ingenuo).** `score_published_forecasts` lee todas las carpetas de versión del negocio, de la más antigua a la más nueva por nombre (el nombre empieza con la semana y el momento del entrenamiento). Una semana se califica solo si ya cerró (su lunes más 7 días ≤ `as_of`); una versión sin semanas cerradas espera y no cuenta como acierto. Por versión, por producto (sumando todas las versiones) y por negocio se reportan WAPE, `naive_wape`, `wape_vs_naive` y MAE en unidades por producto y semana. Un producto pronosticado que no vendió nada suma todo su pronóstico como error. La **tendencia** compara `wape_vs_naive` de la última versión con el promedio de hasta 4 anteriores: `improving` si baja más de 5 %, `worsening` si sube más de 5 %, `steady` en medio y `not_enough_versions` con menos de dos. Una prueba entrena dos cortes del conjunto fijo y exige las mismas cifras que `pos-evaluate`: las dos mediciones son la misma definición.
- **Combos.** `measure_combo_outcomes` reconstruye `/combos` del día `suggested_on` con los mismos umbrales y el filtro de margen, y mide esos pares en los tickets de `[suggested_on, suggested_on + follow_days)` (28 días por omisión, máximo 365) con las mismas cuentas (`measure_pairs`, nuevo en `baskets/rules.py`). Cada par queda `held` (el lift sigue en el mínimo o más), `weakened` (sobre el azar, bajo el mínimo), `vanished` (no más que el azar, o nunca juntos) o `too_few_tickets` (uno de los dos se vendió en menos tickets que el mínimo). La tasa de acompañamiento (*attach rate*) es la mayor de las dos confianzas, la misma que usa el umbral. `held_share` cuenta solo los pares juzgados y `window_complete` avisa si la ventana todavía no termina.
- **Promociones (opción 2).** La corrida de una regla son los días en que su id aparece en renglones de venta; sus productos, los que se vendieron con ella. Se comparan todas las ventas de esos productos (con o sin promoción) durante la corrida contra el mismo número de días justo antes, y el resto de la tienda en los mismos dos periodos es la base comparable: `adjusted_revenue_uplift = (1 + uplift de los productos) / (1 + cambio del resto) − 1`. El margen es el ingreso antes de IVA menos el costo que la caja usaría hoy; un costo desconocido hace desconocido el margen, nunca cero. Estados: `measured`, `running` (la regla apareció en el último día leído), `no_baseline` (el periodo previo empieza antes de la primera venta de esos productos o no vendió nada).
- **Columna esperada:** `sale_line.promotion_rule_id` (texto, nulo sin promoción) en la base de la caja, que llega con F3-14. `RegisterSqliteSource.promotion_lines` revisa si la columna existe; si no, lanza `PromotionDataUnavailable`. Las fuentes sin ese método (PostgreSQL del núcleo y bodega dbt, que todavía no la copian) también cuentan como «sin datos». En ese caso la respuesta es **200** con `status` `no_promotion_data`, el mensaje y `expected_column`, sin adivinar. Si F3-14 usa otro nombre, solo cambia `PROMOTION_RULE_COLUMN`.
- **Exposición:** `GET /outcomes/forecasts`, `GET /outcomes/combos?suggested_on=...` y `GET /outcomes/promotions`, solo para el dueño y su negocio (el negocio sale del token, como `/combos` y `/seasons`). Leen `ANALYTICS_SOURCE` (o `ANALYTICS_REGISTER_DB`) y, el de pronósticos, `ANALYTICS_FORECAST_DIR`; sin ellas responden 503. En la terminal, `pos-outcomes forecasts|combos|promotions --tenant ... --source ...`.
- **Determinista, por negocio y de solo lectura.** Nada escribe artefactos ni toca la compuerta del reentrenamiento (ADR 0139); una fila o un `forecast.json` de otro negocio detiene la medición (`TenantMismatchError`). Las pruebas usan solo datos inventados y el conjunto fijo `v1`.

## Consecuencias
- Positivas: el dueño ve si los pronósticos mejoran semana a semana y contra qué; sabe qué combos siguen vivos antes de imprimir otro cartel; la medición de promociones está lista para el día en que la caja las cobre, sin migraciones nuevas.
- Negativas: las versiones de pronóstico se acumulan sin límite (pocos KB cada una; si un día pesan, se archivarán sin borrar la historia de calificaciones); la diferencia en diferencias supone que el resto de la tienda no se movió por la promoción (si la pintura en oferta le quita ventas a otra pintura, el efecto real es menor); dos promociones simultáneas sobre los mismos productos se miden por separado y se reparten el efecto; mientras el núcleo y la bodega no copien `promotion_rule_id`, solo una copia de `pos.db` mide promociones.
