# ADR 0114: Pronóstico de demanda con un modelo propio por negocio

Estado: Aceptada · Fecha: 2026-12-19 · Concreta F5-10. Se apoya en los ADR 0011 (dinero y cantidades en enteros), 0017 (dbt y DuckDB locales), 0042 (el núcleo valida los tokens), 0061 y 0100 (ventas canceladas) y 0107 (ventas movidas de día).

## Contexto
El dueño pidió «un modelo propio, replicable para cada negocio»: el producto es un SaaS de varios negocios y la demanda de una tlapalería no se parece a la de una farmacia. La tarea F5-10 pide estimar la demanda **con su margen de error**.

Dos hechos condicionan el diseño:
- La mayoría de los productos de una tlapalería se venden **poco y a saltos** (demanda intermitente). Un modelo de aprendizaje automático no siempre le gana a un método simple en ese tipo de series.
- La caja todavía no sincroniza ventas al núcleo, así que los eventos de F5-01 y las tablas de F5-02 aún no tienen datos de producción. La única fuente real hoy es la base SQLite de la caja (`pos.db`).

## Decisiones

### Un modelo por negocio, con el mismo código versionado
- El mismo código entrena **un modelo por `tenant_id`**, con **solo las filas de ese negocio**. Ninguna fila de un negocio llega al modelo de otro.
- La lectura filtra por `tenant_id` en la consulta, y además la construcción de las series **se detiene** (`TenantMismatchError`) si llega una fila de otro negocio: defensa en profundidad (*defense in depth*) contra un adaptador mal escrito.
- Los artefactos viven en `<raíz>/tenants/<tenant_id>/<versión>/`: `metadata.json`, `forecast.json` y, si se usa, `challenger.joblib`. `latest.json` del negocio apunta a la versión publicada y se escribe al final y de forma atómica. El `tenant_id` y la versión solo aceptan letras, dígitos, `-` y `_`, así que no pueden salir de su carpeta.
- `metadata.json` registra: negocio, versión del modelo, versión del pipeline, *git sha*, fuente (solo su tipo, nunca la ruta), ventana de entrenamiento, configuración y semilla, variables (*features*), métricas del *backtest* por segmento y método, y la decisión por segmento.

### Campeón y retador (*champion/challenger*)
- **Líneas base** (*baselines*), siempre calculadas: promedio móvil de 4 y de 12 semanas y estacional ingenuo (*seasonal naive*, mismas semanas del año anterior, solo con un año de historia) para productos estables; **Croston** y **TSB** para demanda intermitente.
- **Segmentos** por Syntetos-Boylan: intervalo medio entre ventas (ADI, corte 1.32) y variación de los tamaños (CV², corte 0.49) dan `smooth`, `erratic`, `intermittent` y `lumpy`; sin ventas, `no_demand` (pronóstico cero).
- **Retador**: un `HistGradientBoostingRegressor` de scikit-learn **por negocio**, entrenado con todos sus productos, con pérdida Poisson (cantidades que no son negativas y casi siempre son cero) y variables de rezago (*lags* 1, 2, 3, 4, 8, 12), promedios de 4, 12 y toda la historia, proporción de semanas con venta, semanas desde la última venta y calendario (semana del año en seno y coseno, mes). Pronostica semana por semana alimentando su propio pronóstico. Semilla fija (42) y sin *early stopping*: el mismo dato da el mismo resultado.
- **Evaluación**: *backtesting* con origen móvil (*rolling-origin*): 6 orígenes una semana aparte, 4 semanas de horizonte, al menos 4 semanas de historia antes del primero. Cada origen solo ve lo anterior, y el retador se reentrena en cada uno. La métrica es **WAPE** (error absoluto total entre demanda real total), que no divide entre cero en semanas sin venta y pesa más los productos que más se venden.
- **Compuerta**: en cada segmento se elige la mejor línea base, y el retador la reemplaza **solo si su WAPE es al menos 5 % menor**. Si no, se sirve la línea base. La elección y su razón quedan por segmento en la metadata (`challenger_beats_baseline`, `baseline_not_beaten`, `no_demand_in_backtest`…).
- **Poca historia**: con menos de **12 semanas completas** no se entrena el retador; todos los segmentos usan línea base con la razón `insufficient_history`.

### Unidad de tiempo y datos
- Semanas completas de lunes a domingo, en hora local de la tienda (UTC−6 fijo, como la caja). La semana en curso no cuenta. Una venta cuenta en el día en que la cuentan los reportes de la caja: su último cambio de día (E1-74), si no el día capturado (E1-60), si no cuando se cobró.
- Solo cuentan las ventas `completed`. Una venta devuelta completa es una **venta cancelada** (ADR 0061 y 0100) y nunca es demanda, sin importar cuándo se canceló: a diferencia del resumen del día, el pronóstico no necesita que un periodo ya cerrado se quede igual. Las devoluciones parciales restan su cantidad de la línea. Los cobros no terminados (`status = 'cancelled'`) no cuentan.
- Las cantidades viajan en milésimas enteras (`quantity_milli`) de la unidad del producto (pieza, metro, kilo, litro); un producto y su unidad son una serie. Por dentro, la estadística usa números de punto flotante, pero el pronóstico sale redondeado a milésimas enteras y la API lo muestra además como texto con tres decimales. No hay dinero en este módulo.
- **Margen de error**: el error absoluto medio por semana del producto con el método de su segmento en el *backtest*; el rango es el pronóstico más y menos ese error (nunca menor que cero). Sin *backtest*, no hay rango.

### Fuente de datos intercambiable
- `SalesSource` es una interfaz con un solo método: la demanda diaria de un negocio.
- El primer adaptador, `RegisterSqliteSource`, lee una copia de `pos.db` con la extensión `sqlite` de DuckDB, en solo lectura. La imagen de la API la instala al construirse.
- `FrameSalesSource` recibe un `DataFrame` de Polars: lo usan las pruebas y lo usará el adaptador de los *marts* de dbt alimentados por los eventos de F5-01 y F5-02.

### Entradas
- Línea de comandos: `pos-forecast train --tenant <id> --source <pos.db> [--artifacts <dir>] [--as-of AAAA-MM-DD] [--horizon 4]` entrena, decide y publica; `pos-forecast predict ...` vuelve a pronosticar con el modelo publicado sobre ventas más nuevas. `ANALYTICS_FORECAST_DIR` es la raíz por omisión.
- `GET /demand-forecast`: solo el dueño (el núcleo valida el token, ADR 0042). El negocio sale de la respuesta del núcleo, **nunca de la petición**, así que nadie lee el pronóstico de otro. Lee el `forecast.json` publicado; no entrena ni toca ventas. Sin `ANALYTICS_FORECAST_DIR` responde 503; sin modelo, 404.

## Consecuencias
- El servicio de analítica suma Polars, DuckDB, scikit-learn, NumPy y joblib.
- `challenger.joblib` se carga con *pickle*: solo este servicio escribe la carpeta de artefactos, que nunca recibe archivos de fuera.
- Con la copia real de la tienda (380 ventas cobradas del 12 de noviembre al 11 de diciembre, 384 productos vendidos) hay **4 semanas completas**: todo es línea base con `insufficient_history`, y con la configuración por omisión ni siquiera hay origen de *backtest*. Un diagnóstico con orígenes de una semana da WAPE de 0.50 en `smooth` (5 productos), 0.70 en `erratic` (1), 1.19 en `intermittent` (368) y 0.99 en `lumpy` (10). En semanas sueltas, un producto que se vende una vez al mes tiene un WAPE semanal mayor que 1; para esos productos importa más el total de varias semanas, que es lo que usará el reabasto.
- El retador se activará solo cuando haya 12 semanas o más y le gane a la línea base; hasta entonces el sistema dice por qué no lo usa.

## Más adelante, no ahora
- **Modelo global entre negocios** para el arranque en frío (*cold start*) de un negocio nuevo: aprender patrones de varios negocios ayudaría a quien no tiene historia. Requiere el **consentimiento explícito de cada negocio** cuyas ventas se usen, y anonimizar productos. **No se construye ahora.**
- Evaluar los intermitentes por el total del horizonte, intervalos por cuantiles y zona horaria por negocio.
- Programar el reentrenamiento (n8n o Cloud Run Jobs) cuando las ventas lleguen por eventos.

## Alternativas descartadas
- **Un solo modelo con todos los negocios**: mezcla datos de negocios que no lo autorizaron y una tienda grande dominaría a las chicas.
- **Siempre el modelo de aprendizaje automático**: con demanda intermitente y poca historia suele perder contra Croston; la compuerta lo hace demostrar que gana.
- **MAPE**: divide entre cero en las semanas sin venta, que son la mayoría.
- **Leer el núcleo (PostgreSQL)**: todavía no recibe las ventas de la caja.
