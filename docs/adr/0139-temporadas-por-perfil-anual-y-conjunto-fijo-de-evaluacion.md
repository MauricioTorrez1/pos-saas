# ADR 0139: Temporadas por perfil anual y conjunto fijo de evaluación de sugerencias

Estado: Aceptada · Fecha: 2026-12-24 · Concreta F5-05 y F5-15. Se apoya en los ADR 0114 (pronóstico por negocio), 0116 (análisis de surtido), 0119 (fuente intercambiable `ANALYTICS_SOURCE`), 0124 (reentrenamiento semanal) y 0134 (combos).

## Contexto
**F5-05** pide anticipar temporadas: qué productos venden más en ciertas semanas del año, cuándo llega el pico, cuánto sube y con cuántas semanas de anticipación empieza a subir, para pedir a tiempo (impermeabilizante antes de lluvias, series navideñas antes de diciembre). La tienda lleva pocos meses en el sistema: con menos de un año no hay forma de distinguir una temporada de una racha, y con un solo año tampoco se sabe si el pico se repite.

**F5-15** pide un conjunto fijo que detecte si la calidad de las sugerencias empeora. Hoy el pronóstico se califica con su propio *backtest* (prueba hacia atrás) sobre los datos de cada negocio, pero esos datos cambian cada semana, así que no sirven para saber si un cambio de código empeoró las cosas. El reentrenamiento semanal (ADR 0124) publica lo que entrena sin compararlo con nada fijo.

## Opciones
**Método de temporadas**
1. **STL o descomposición clásica (`statsmodels`).** Es el estándar, pero agrega una dependencia, la media móvil de 52 semanas se come medio año en cada extremo (con dos años solo queda uno útil) y no dice por sí sola «cuándo empieza a subir».
2. **Prueba de periodicidad (autocorrelación en el rezago 52 o periodograma).** Dice si hay ciclo, pero no dónde está el pico ni cuánto sube, y con ventas semanales escasas es muy ruidosa.
3. **Perfil anual por ciclos completos, en NumPy.** Se cortan los últimos años completos (52 semanas contadas desde el final), cada año se divide entre su propio promedio (así el crecimiento del negocio no parece temporada), se suaviza con una media móvil circular de 3 semanas y se promedian. Dos cifras deciden: **fuerza** = 1 − var(residuo)/var(serie), la parte de la variación que explica el perfil (la misma medida de Hyndman que usa STL), y **consistencia** = correlación media entre los años, que dice si todos los años tuvieron el pico en el mismo lugar.

**Historial mínimo**
1. Un año: se vería un pico, pero no si se repite. Es adivinar.
2. **Dos años completos (104 semanas)**: al menos una comparación entre años. Con menos, la respuesta es `insufficient_history` con las semanas que faltan.

**Uso en el pronóstico**
1. Nada: solo reporte.
2. **Un método base más, `seasonal_average`**, candidato de los segmentos `smooth` y `erratic`: el promedio de 12 semanas sin la temporada, multiplicado por el índice de cada semana futura, solo si el producto pasó la prueba de temporada (si no, es el promedio simple). El *backtest* decide si gana, como con los demás (ADR 0114), así que la API del pronóstico no cambia.

**Evaluación**
1. Calificar con datos reales de la tienda: cambian, son privados y no pueden ir en el repositorio.
2. **Conjunto sintético versionado y comprometido en el repositorio**, generado con semilla por un script que también se compromete; una prueba vuelve a generarlo y exige los mismos bytes.

**Compuerta del reentrenamiento**
1. Comparar cada negocio contra su versión anterior con su propio *backtest*: la ventana cambia cada semana y el método nuevo siempre gana en su propio *backtest*, porque se elige ahí.
2. **Calificar el código del trabajo en el conjunto fijo** y compararlo con la última corrida aceptada (o con la referencia comprometida la primera vez): si empeora más que la tolerancia, no se entrena a nadie y cada negocio se queda con la versión que ya publicaba.

## Decisiones
- **Temporadas por perfil anual (opción 3), con dos años completos como mínimo.** Un producto es `seasonal` si la fuerza es al menos **0.3**, la consistencia al menos **0.5** y su semana más alta está al menos **25 %** sobre lo usual. El **pico** son las semanas alrededor de la más alta que están a la mitad de su altura o más (ancho a media altura, *full width at half maximum*), así que las semanas de subida antes de él cuentan como **anticipación** (`lead_weeks`): las semanas seguidas, antes del pico, que ya están sobre lo usual y van subiendo (máximo 12). Los demás estados: `not_seasonal`, `too_few_sales` (menos de 8 semanas con venta en algún año) e `insufficient_history` (el negocio tiene menos de 104 semanas, o el producto nació después del inicio de los dos últimos años). Nunca se marca una temporada con menos.
- **Próxima temporada:** la posición del pico en el ciclo se repite cada 52 semanas; se reporta la próxima que no ha terminado: `rise_starts_on`, `peak_starts_on`, `peak_ends_on` y `weeks_until_rise` (0 si ya empezó).
- **El negocio completo:** el mismo perfil sobre cuántos productos vende cada semana (no cantidades, porque piezas, metros y kilos no se suman), y los **días fuertes de la semana** con al menos 8 semanas completas: índice por día, el más fuerte y el más flojo.
- **Determinista y por negocio.** Sin azar; el negocio sale de la fuente y una fila de otro negocio detiene el análisis (`TenantMismatchError`).
- **Exposición:** `GET /seasons` solo para el dueño y su negocio (el negocio sale del token, como `/combos`); sin fuente responde 503 `seasons_not_configured`, sin ventas 404 `no_history`. En la terminal, `pos-analytics seasons --tenant ... --source ...`. Lee la misma `ANALYTICS_SOURCE` (PostgreSQL del núcleo, bodega dbt o copia de `pos.db`).
- **`seasonal_average` en el pronóstico (opción 2)** y la versión del *pipeline* pasa a **1.1.0**. Con menos de dos años responde `None` y no compite, igual que `seasonal_naive`.
- **Conjunto `v1` (opción 2):** tres negocios inventados en `services/analytics/src/pos_analytics/evaluation/data/v1/`: una ferretería de tres años con seis temporadas plantadas, productos estables e intermitentes, sábado fuerte y 1,200 tickets con tres combos plantados más uno (taladro y brocas) que vende bajo el margen; una tienda de poco más de dos años con dos temporadas y crecimiento; y una de 30 semanas con un pico aislado, donde la única respuesta correcta es «no alcanza el historial». `truth.json` guarda las respuestas esperadas, medidas con las mismas definiciones sobre la demanda esperada sin ruido. Un conjunto nuevo es una carpeta nueva (`v2`), nunca una edición de `v1`.
- **Métricas** (`pos-evaluate`): pronóstico entrenado en dos cortes y calificado en las 4 semanas siguientes, con **WAPE**, **MAE** en unidades por producto y semana, y `wape_vs_naive` contra repetir la última semana; combos con **precisión** y **recall** de los pares plantados y si el par bajo el margen quedó fuera; temporadas con precisión y recall, error en semanas del inicio del pico y de la anticipación, y si el negocio joven recibió `insufficient_history`.
- **Tolerancias** (`GATE_RULES`): WAPE +0.01; `wape_vs_naive` +0.02 y nunca sobre 1.0 (el pronóstico debe ganarle al ingenuo); MAE +0.15 unidades; precisión y recall −0.05; errores de semana +1; «par bajo el margen fuera» e «historial insuficiente dicho» son absolutos (siempre 1.0). Como todo es determinista, la prueba de CI exige además que las cifras coincidan con `reference.json` con una diferencia de **0.005** como máximo (el punto flotante del retador cambia un poco entre Windows y Linux): si un cambio las mueve a propósito, se actualiza la referencia con `pos-evaluate --write-reference` en el mismo PR y el revisor ve el cambio.
- **CI:** las pruebas de `tests/test_evaluation.py` corren en el trabajo **Python** que ya existe; no hace falta un trabajo nuevo.
- **Compuerta del reentrenamiento (opción 2):** `pos-forecast retrain` califica primero el conjunto y compara con `<artefactos>/evaluation/accepted.json` (o con la referencia si no hay o es de otra versión del conjunto). Si pasa, esa corrida queda como la aceptada y se entrena a todos. Si no, imprime una línea `ERROR` con `action=kept_previous_models` y las métricas que empeoraron, no entrena a nadie (cada `latest.json` sigue igual) y termina con código 1 para que el programador del trabajo lo marque. `--skip-evaluation` existe solo para recuperar a mano. No se agregó ninguna variable al trabajo de Cloud Run.

## Consecuencias
- Positivas: la tienda no recibe temporadas inventadas; el dueño sabe cuántas semanas le faltan; el pronóstico aprovecha la temporada cuando la hay sin cambiar su API; cualquier cambio que empeore pronóstico, combos o temporadas falla en CI, y una imagen mala no publica modelos peores.
- Negativas: la tienda no verá temporadas hasta tener dos años de ventas en el sistema (las ventas importadas de Eleventa podrían adelantarlo si algún día se cargan); el conjunto es sintético y no captura todo lo raro de una tienda real; la evaluación tarda alrededor de un minuto en cada CI y en cada reentrenamiento; con los umbrales por omisión la precisión de combos en el conjunto es 0.375 (pares de ruido con pocos tickets pasan el lift), y queda medida para mejorarla después sin empeorarla.
