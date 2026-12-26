# Analytics service

Python service for analytics and AI, with no business rules: the Java core decides, and this service only reads and suggests. For now it holds a minimal FastAPI API and a dbt project with synthetic data.

| Path | Contents |
| --- | --- |
| `src/pos_analytics/` | FastAPI application, with `GET /health`, `POST /catalog-pages/read`, `POST /catalog-matching/group` and `GET /demand-forecast`, `GET /model-health`, `GET /abc-classification`, `GET /slow-movers`, `GET /combos`, `GET /seasons` and `GET /outcomes/forecasts`, `/outcomes/combos`, `/outcomes/promotions` |
| `src/pos_analytics/forecast/` | Demand forecast per tenant: sources, baselines, challenger, backtest, artifacts and the `pos-forecast` command |
| `src/pos_analytics/assortment/` | ABC, XYZ, turnover and slow movers per tenant, and the `pos-analytics` command |
| `src/pos_analytics/baskets/` | Products bought together and the minimum-margin filter of their combos |
| `src/pos_analytics/seasons/` | Seasonal products, their next season and the busy days of the week |
| `src/pos_analytics/evaluation/` | The fixed synthetic evaluation set, its scoring, the quality gate and the `pos-evaluate` command |
| `src/pos_analytics/outcomes/` | What each suggestion expected against what happened: forecasts, combos and promotions, and the `pos-outcomes` command |
| `src/pos_analytics/explanations/` | Spanish explanations of each suggestion, by Claude with checked figures or by templates |
| `tests/` | pytest tests of the API |
| `dbt/` | dbt project that runs on DuckDB |
| `Dockerfile` | The API and dbt images of the `analytics` Compose profile |

## API
Run the tests from this folder:

```bash
uv run pytest
```

## Paper catalog reader (E1-53)
`POST /catalog-pages/read` takes one photo of a printed supplier catalog page as the raw body (`image/jpeg` or `image/png`, up to 5 MB), or a scanned PDF (`application/pdf`, up to 20 MB and 4 pages) and returns the proposed rows: `supplier_code`, `description`, `purchase_unit`, `pieces_per_unit`, `cost_e6` (millionths of a peso, as digit text), `confidence` and `issues`. Doubtful values are flagged, never guessed. Only the owner may call it: the service asks the core `GET /me` with the bearer token. Nothing is stored.

| Variable | Purpose |
| --- | --- |
| `ANTHROPIC_API_KEY` | Claude API key. Without it the endpoint answers 503 |
| `CATALOG_READER_MODEL` | Model id, `claude-opus-5-5` by default |
| `ANALYTICS_CORE_API_URL` | Address of the core, used to check the owner |

The tests use a fake client and never reach the network. [ADR 0069](../../docs/adr/0069-lectura-de-catalogos-en-papel-con-claude.md) explains the model, the cost per page and why a person approves every row.

## Equivalent products (E1-63)
`POST /catalog-matching/group` takes up to 200 supplier price-list items that the register's own rules could not group (`id`, `supplier` as a letter, `description`, `purchase_unit`, `pieces_per_unit`; never costs nor supplier names) and returns the groups Claude thinks are the same product, each with a reason in Spanish and a confidence. Impossible groups (unknown items, two items of one supplier, an item twice) are dropped; the register vetoes the rest against its rules and the owner approves each one. The register calls it with `Authorization: Device <token>`; the owner of the panel may call it with a bearer token.

| Variable | Purpose |
| --- | --- |
| `ANALYTICS_REGISTER_TOKEN` | Device token of the register, compared in constant time. Without it the register is refused (503) |
| `CATALOG_MATCHER_MODEL` | Model id, `claude-opus-5-5` by default |

[ADR 0079](../../docs/adr/0079-productos-equivalentes-entre-catalogos.md) explains the rules, the veto and what never leaves the register.

## Demand forecast (F5-10)
One model per business, trained with the same versioned code on **that business's sales only**. Baselines are always computed (moving averages and seasonal naive for steady products, Croston and TSB for intermittent ones); a scikit-learn `HistGradientBoostingRegressor` per tenant, with lag and calendar features, replaces the baseline of a demand segment only when its rolling-origin backtest WAPE is at least 5 % lower. Under 12 complete weeks of history only baselines are used, and the metadata says so.

Train from a copy of the register database (read-only, through DuckDB's sqlite extension), then forecast again with the published model:

```bash
uv run pos-forecast train --tenant <tenant-id> --source /path/to/pos.db --artifacts ./artifacts
uv run pos-forecast predict --tenant <tenant-id> --source /path/to/pos.db --artifacts ./artifacts
```

Each run writes `artifacts/tenants/<tenant-id>/<model-version>/` with `metadata.json` (tenant, model and pipeline version, git sha, training window, features, seed, backtest WAPE per segment and method, and the method chosen per segment with its reason), `forecast.json` (per product and week, in thousandths of its unit, with a range from the backtest error) and `challenger.joblib` when some segment uses it. `latest.json` names the published version. Artifacts hold business data and are ignored by Git.

`GET /demand-forecast` returns the published forecast of the caller's own business: the tenant comes from the core's answer about the owner token, never from the request. Quantities come as `quantity_milli` and as text with three decimals.

`GET /model-health` reads only the `metadata.json` of that same published version, for the owner panel's «Análisis» screen (F5-19): the day of the last training, the weeks of history against the 12 the challenger needs, `insufficient_history`, and per segment the champion against its best baseline with both backtest WAPEs. Same owner-only rule and the same `404 no_forecast` for a business never trained.

| Variable | Purpose |
| --- | --- |
| `ANALYTICS_FORECAST_DIR` | Artifact root, read by the endpoint and the default of `--artifacts`. Without it the endpoint answers 503 |
| `GIT_SHA` | Commit recorded in the metadata; `git rev-parse HEAD` is used when it is missing |

### Weekly retraining (F5-18)
`pos-forecast retrain` trains every listed business in one run and prints one JSON line per business, which Cloud Logging reads as a structured entry: status (`trained`, `no_sales` or `failed`), `insufficient_history`, and the WAPE and champion or challenger of each segment. A failing business does not stop the others; the exit code is 1 when any failed.

```bash
ANALYTICS_DB_PASSWORD=... uv run pos-forecast retrain --tenants <id>,<id> --source "postgres://pos_analytics@localhost:5432/pos" --artifacts ./artifacts
```

| Variable | Purpose |
| --- | --- |
| `RETRAIN_TENANTS` | Default of `--tenants`: ids separated by commas or spaces |
| `ANALYTICS_SOURCE` | Default of `--source`, without the password |

Before training anyone, `retrain` runs the **evaluation gate** (F5-15): it scores its own code on the fixed evaluation set and compares the scores with the last accepted run (`<artifacts>/evaluation/accepted.json`, or the committed reference the first time). If the code is worse beyond the tolerances, nothing is trained, every business keeps the model its `latest.json` names, one `ERROR` line says `action=kept_previous_models` and which metrics regressed, and the exit code is 1. `--skip-evaluation` exists only to recover by hand. The job needs no new variable.

In production a Cloud Run Job runs it every Sunday with the same image and writes to a Cloud Storage bucket mounted at `ANALYTICS_FORECAST_DIR`, inside the free tier ([ADR 0124](../../docs/adr/0124-reentrenamiento-semanal-en-cloud-run-job.md), step 19 of `docs/despliegue-en-la-nube.md`).

The tests use invented sales of several tenants. [ADR 0114](../../docs/adr/0114-pronostico-de-demanda-por-negocio.md) explains the isolation, the gate, the metrics and the cross-tenant model left for later, with consent.

## ABC, turnover and slow movers (F5-11, F5-03)
Both read one business only, from the same copy of the register database as the forecast: the catalog with the cost the register uses (typed by the owner, else the last cost of the ledger), the inventory ledger and the net sales. Stock is the running sum of the ledger, never a stored column. A product without cost is flagged `missing_cost`, never valued at zero.

- **ABC** ranks products by gross profit (revenue before VAT minus cost of goods sold), or by revenue. A product is A while the share accumulated before it is under 80 %, B up to 95 %, C the rest; ties share a class. **XYZ** uses the coefficient of variation of complete weekly sales (X up to 0.5, Y up to 1.0), from 4 complete weeks. **Turnover** is cost of goods sold over the average daily inventory value, with days of inventory. The window never starts before the business's history.
- **Slow movers** hold stock and did not sell in 60, 90 or 180 days, ranked by money tied up (stock × unit cost). Discontinued products and products known for less than the shortest window are left out and counted. Each row carries a `reason_code` (`never_sold`, `no_sale_in_window`) and the figures behind it.

```bash
uv run pos-analytics abc --tenant <tenant-id> --source /path/to/pos.db --metric gross_profit --days 90
uv run pos-analytics slow-movers --tenant <tenant-id> --source /path/to/pos.db --windows 60,90,180
```

`GET /abc-classification?metric=revenue&days=90` and `GET /slow-movers?windows=60&windows=90` answer only the owner, for the business of their token. Money comes in integer cents, unit costs in millionths of a peso (`unit_cost_e6`), and quantities in thousandths with their text with three decimals.

| Variable | Purpose |
| --- | --- |
| `ANALYTICS_SOURCE` | Where the endpoints read: `postgres://...`, a `.duckdb` warehouse or a `pos.db` path (see below) |
| `ANALYTICS_DB_PASSWORD` | Password of the `pos_analytics` role for a `postgres://` source. Never put it in the URL |
| `ANALYTICS_REGISTER_DB` | Copy of the register database, used when `ANALYTICS_SOURCE` is not set. Without either the endpoints answer 503 |

The tests use invented products of several tenants. [ADR 0116](../../docs/adr/0116-abc-rotacion-y-lento-movimiento.md) explains the boundaries, ties, missing costs and exclusions.

## Combos: bought together, never below the minimum margin (F5-04, F5-06)
A basket is one completed sale with the products it kept after returns (a sale given back whole never counts). For every pair of products the analysis counts the tickets that hold both and gives:

- **support**: share of all tickets that hold both;
- **confidence** A→B and B→A: of the tickets with one product, the share that also holds the other;
- **lift**: how many times more often the pair appears than if both were bought independently (1 is chance).

A pair becomes a combo with at least 5 tickets together, a lift of 1.2 or more and a confidence of 0.1 or more in either direction, over the last 180 days; inactive and sample products are left out. Nothing is random, so the same tickets always give the same combos in the same order, and each business gets its own.

Each combo is one sale unit of each product. Its price is what the business actually charged before VAT for those units in the window; its cost is the cost the register uses today. The **minimum-margin filter** (margin = (price − cost) / price, in basis points) keeps only combos that respect the owner's minimum (15 % by default) and says how far the combo may drop: `min_price_cents` (rounded up to the cent, so the limit itself respects the minimum), `max_discount_cents` and `max_discount_bp`. A combo with a product of unknown cost is never valued at zero: it is left out and counted in `summary.left_out.unknown_cost`, or listed with `margin_status: "unknown_cost"` when asked. Python only proposes; the owner decides any discount when approving it (F5-08).

```bash
uv run pos-analytics combos --tenant <tenant-id> --source /path/to/pos.db --days 180 --min-margin 20
uv run pos-analytics combos --tenant <tenant-id> --source /path/to/pos.db --min-baskets 3 --include-unknown-cost
```

`GET /combos?days=180&min_baskets=5&min_lift=1.2&min_confidence=0.1&min_margin_bp=2000&include_unknown_cost=false` answers only the owner, for the business of their token, from `ANALYTICS_SOURCE` or `ANALYTICS_REGISTER_DB` (503 `combos_not_configured` without either, 404 `no_history` without tickets in the window). The dbt marts add sales up per day, so they cannot tell tickets apart and are refused; use the core or a register database. [ADR 0134](../../docs/adr/0134-combos-por-pares-con-lift-y-filtro-de-margen.md) explains the choice of pairs with lift over Apriori or FP-Growth, and the filter.

## Seasons (F5-05)
A season is only claimed when it was seen repeat. The last whole years of weekly demand (52 weeks counted back from the end) are each divided by their own average, smoothed with a 3-week circular moving average and averaged into one yearly profile. A product is `seasonal` when the profile explains at least 30 % of its week-to-week variation (**strength**), its years correlate at 0.5 or more (**consistency**) and its highest week is at least 25 % above the usual one. The **peak** is the run of weeks at half the highest height or more; the weeks before it that already climb above the usual week are the **lead** (`lead_weeks`), when the owner should already have stock.

With fewer than **104 complete weeks** the answer is `annual_status: "insufficient_history"` with the weeks missing, and no product is called seasonal: the service says so instead of guessing. A product born after the start of the last two years is `insufficient_history` too; one too sparse to read is `too_few_sales`. For each seasonal product the report dates the next season that has not ended: `rise_starts_on`, `peak_starts_on`, `peak_ends_on` and `weeks_until_rise`. The summary adds the yearly pattern of the whole business (from how many products it sells each week, because pieces and meters do not add up) and, with 8 complete weeks or more, the busy days of the week.

```bash
uv run pos-analytics seasons --tenant <tenant-id> --source /path/to/pos.db
```

`GET /seasons?limit=100` answers only the owner, for the business of their token, from `ANALYTICS_SOURCE` or `ANALYTICS_REGISTER_DB` (503 `seasons_not_configured` without either, 404 `no_history` without sales). Every source works, the dbt marts included. The forecast uses the same profile in a new baseline, `seasonal_average` (the 12-week average with the season on top), which competes in the backtest of steady products only with two years of history (pipeline 1.1.0). [ADR 0139](../../docs/adr/0139-temporadas-por-perfil-anual-y-conjunto-fijo-de-evaluacion.md) explains the method and its thresholds.

## Evaluation of the suggestions (F5-15)
`src/pos_analytics/evaluation/data/v1/` holds a fixed, synthetic evaluation set: three invented businesses (a three-year hardware store with six planted seasons, a busy Saturday and tickets with three planted combos plus one below the margin; a two-year store with two seasons and growth; a 30-week store where the only right answer about seasons is «not enough history») and `truth.json` with the expected answers. `generate.py` writes it with a fixed seed, and a test checks that it gives the same bytes again. A new set is a new folder (`v2`), never an edit of `v1`. No real store data is in it.

```bash
uv run pos-evaluate                    # score the code and compare it with reference.json; exit 1 on regression
uv run pos-evaluate --write-reference  # only when a change moves the scores on purpose; commit it in the same PR
```

| Metric | Means | May move |
| --- | --- | --- |
| `forecast.wape`, `forecast.mae_units` | Miss of the pipeline trained at two cut weeks, over the next 4 weeks | +0.01, +0.15 units |
| `forecast.wape_vs_naive` | Its WAPE over that of repeating the last week | +0.02, never over 1.0 |
| `combos.precision`, `combos.recall` | Planted pairs among the combos found, and found among the planted | −0.05 |
| `combos.below_margin_left_out` | The pair below the margin is never shown | always 1.0 |
| `seasons.precision`, `seasons.recall` | Planted seasonal products found | −0.05 |
| `seasons.peak_week_error`, `seasons.lead_week_error` | Weeks off in the start of the peak and in the lead | +1 week |
| `seasons.insufficient_history_said` | The 30-week store is told «not enough history» | always 1.0 |

Everything is deterministic, so the pytest suite also requires the scores to match `reference.json` within 0.005 (the floating point of the challenger differs slightly between Windows and Linux); CI runs it in the existing Python job. Scoring takes about a minute.

## Outcome of the suggestions (F5-09)
Compares what each suggestion expected with what then happened, per business, read-only and deterministic:

```bash
uv run pos-outcomes forecasts  --tenant <tenant-id> --source /path/to/pos.db --artifacts ./artifacts
uv run pos-outcomes combos     --tenant <tenant-id> --source /path/to/pos.db --suggested-on 2026-11-01 --follow-days 28
uv run pos-outcomes promotions --tenant <tenant-id> --source /path/to/pos.db --as-of 2026-12-25
```

- **Forecasts.** Every published version stays in its folder (`<root>/tenants/<tenant>/<version>/forecast.json`), so the folders are the history. Each version is scored on the weeks that have closed since (WAPE, MAE in units per product-week and `wape_vs_naive` against repeating the last week the model saw, as in the evaluation set). `summary.trend` is `improving`, `steady`, `worsening` or `not_enough_versions`. A version with no closed week waits.
- **Combos.** The combos of `suggested_on` are rebuilt exactly as `/combos` gave them (same thresholds and margin filter) and measured on the tickets of the following `follow_days`: each pair is `held`, `weakened`, `vanished` or `too_few_tickets`, with the suggested and realized lift and attach rate.
- **Promotions.** Each promotion rule's run (the days it priced sale lines; a line with several rules counts for the first one) is compared with the same number of days just before, for its products, and corrected by the change of the rest of the store (`adjusted_revenue_uplift`); margin before and during, unknown (never zero) when a cost is missing. The register must have the `sale_line_promotion` table, which arrives with F3-14 (migration 49); the core's PostgreSQL reads the same table (ADR 0147). Until then, and with the dbt marts, which do not copy it, the answer is `status: no_promotion_data` with a message, never a guess.

`GET /outcomes/forecasts`, `GET /outcomes/combos?suggested_on=YYYY-MM-DD` and `GET /outcomes/promotions` answer only the owner, for the business of their token, from `ANALYTICS_SOURCE` or `ANALYTICS_REGISTER_DB` (503 `outcomes_not_configured` without either); the forecasts also need `ANALYTICS_FORECAST_DIR` (404 `no_forecast` when nothing was published). [ADR 0143](../../docs/adr/0143-medicion-de-resultados-de-las-sugerencias.md) explains the method.

## Sources (F5-01, F5-02)
Every command and endpoint reads through the same `SalesSource` interface, and every adapter returns the same frames for one tenant only. `--source` picks the adapter by its shape:

| `--source` | Adapter | Reads |
| --- | --- | --- |
| `postgres://pos_analytics@host:5432/postgres` | `PostgresSalesSource` | The core's PostgreSQL, with the read-only role `pos_analytics` and the password in `ANALYTICS_DB_PASSWORD` |
| `warehouse.duckdb` or `duckdb://<path>` | `DbtMartSource` | The dbt marts. Sales and products only: it has no inventory ledger nor ticket lines yet |
| any other path | `RegisterSqliteSource` | A copy of the register database (`pos.db`) |

```bash
export ANALYTICS_DB_PASSWORD=...   # never in the URL: a URL with a password is refused
uv run pos-forecast train --tenant <tenant-id> --source "postgres://pos_analytics@localhost:5432/pos" --artifacts ./artifacts
```

The core source runs every query in a READ ONLY transaction that pins `app.tenant_id` like the core does, so row-level security shows one business. It applies the register's rules: a sale given back whole is cancelled, partial returns are subtracted, and the day is the latest move, else the business day, else the local day at UTC-6. Since V34 the core keeps the cost the owner typed in the register (else the last stock entry with a cost stands in, else null, exactly like the register) and the initial stock of a new product as an `opening_balance` entry of the ledger ([ADR 0121](../../docs/adr/0121-el-nucleo-guarda-costo-y-existencia-inicial-de-la-caja.md)); `is_sample` is still always false. [ADR 0119](../../docs/adr/0119-analitica-lee-el-nucleo-con-un-rol-de-solo-lectura.md) explains the role.

`tests/test_postgres_source.py` writes one synthetic store into a register-shaped SQLite file and into a PostgreSQL with every core migration (Testcontainers), and asserts that both adapters return identical frames. It needs Docker; CI sets `REQUIRE_DOCKER=1` so it never skips there.

## Explanations of suggestions (F5-07)
Each suggestion of the analyses (a slow mover, an ABC class, a forecast week) can carry two or three sentences in Mexican Spanish for the owner, and slow movers also a short social-media post with no price. `explain(suggestion)` returns the `text`, the `post`, the `source` (`model` or `template`), the `fallback_reason` when the template was used, and the `facts` it was built from.

- **No invented numbers.** Claude receives only the product name, the reason code and the figures already written in Spanish, and answers with structured outputs (a JSON schema). Every figure in its text is compared with those facts; one that does not match, or a number written in words, drops the answer for a deterministic Spanish template. There is a template for every reason code.
- **Cheap by default.** `claude-haiku-5-5` with `effort: low`; the fixed instructions are cached with prompt caching; answers are cached by a hash of their facts, so running the same analysis again pays nothing; and each business has a daily limit of requests and tokens.
- **Private.** The business id, customers and other businesses never travel; the product name is the only text about the product.
- **Works at $0.** Without `ANTHROPIC_API_KEY` no client is created and every explanation comes from the templates.

```bash
uv run pos-analytics slow-movers --tenant <tenant-id> --source /path/to/pos.db --explain --explain-limit 20
uv run pos-analytics abc --tenant <tenant-id> --source /path/to/pos.db --explain
```

`GET /slow-movers`, `GET /abc-classification` and `GET /demand-forecast` add an `explanation` to their first rows with `?explain=true&explain_limit=20` (at most 50). Without `explain` the answers do not change.

To use Claude locally, put the key in the `.env` file at the root of the repository, which Git ignores (never commit it), or export it in your shell before running the command:

```powershell
$env:ANTHROPIC_API_KEY = "<your key from the Claude Console>"
```

| Variable | Purpose |
| --- | --- |
| `ANTHROPIC_API_KEY` | The only place the key is read from. Without it the templates are used and nothing is billed |
| `EXPLANATIONS_MODEL` | Model id, `claude-haiku-5-5` by default |
| `EXPLANATIONS_MAX_REQUESTS_PER_DAY` | Requests per business and local day, 100 by default; 0 turns the model off |
| `EXPLANATIONS_MAX_TOKENS_PER_DAY` | Tokens per business and local day (input, output and cache), 150000 by default |
| `EXPLANATIONS_CACHE_DIR` | Folder of the cached explanations and the daily counters, `~/.cache/pos-analytics/explanations` by default |

With about 50 suggestions a week the estimate is about $0.04 USD a month, and the daily limits cap it at about $2.25 a month per business. The tests mock the Claude client and never call the API. [ADR 0120](../../docs/adr/0120-explicaciones-de-sugerencias-con-claude.md) explains the figure check, the cache, the limits and the cost.

## dbt project
The `core_*` seeds have the shape of the core's tables and hold the same synthetic store as the parity test. Staging (`stg_sales`, `stg_sale_lines`, `stg_products`) applies the same rules as the Python sources, and the marts are:

| Mart | One row per |
| --- | --- |
| `fct_product_daily_sales` | tenant, product, unit and local day, with net quantity in thousandths and net revenue before VAT in cents |
| `dim_product` | tenant and product, with its first and last day of sales |
| `tenant_daily_summary` | tenant and day, with sales, cancelled sales, products sold and net revenue |

dbt tests cover not null, unique keys, relationships and accepted values, plus unit tests for moves, late captures, midnight, cancellations and rounding. The models read the seeds by default. `pos-analytics extract` loads the real core tables instead ([ADR 0123](../../docs/adr/0123-extractor-del-nucleo-a-la-bodega-de-dbt.md)): each business is read in one READ ONLY snapshot with the role `pos_analytics` and row-level security, and its rows replace the ones it had in the `core_raw` schema of the warehouse in one DuckDB transaction, so running it twice changes nothing. The password comes only from `ANALYTICS_DB_PASSWORD`.

```powershell
$env:ANALYTICS_DB_PASSWORD = "..."   # the password the owner set for pos_analytics
uv run pos-analytics extract --tenant <tenant-id> --source postgres://pos_analytics@<host>:5432/postgres --warehouse warehouse.duckdb
```

Then build the models on it with `--vars '{core_data: extracted}' --exclude resource_type:seed resource_type:unit_test` (the unit tests already run on the seeds). `tests/test_extract.py` does the whole path with Testcontainers: core migrations, extraction, `dbt build`, and the mart equal to reading the core directly; it needs `uv sync --group dbt`.

dbt runs in Docker, so you do not need to install it. The project is mounted into the container, so an edited model takes effect on the next run. Run these commands from the repository root.

Load the data, create the models, and run their tests:

```bash
docker compose run --rm dbt build
```

See the result of a model:

```bash
docker compose run --rm dbt show --select fct_product_daily_sales
```

Run only the tests against the data already stored:

```bash
docker compose run --rm dbt test
```

[ADR 0017](../../docs/adr/0017-n8n-y-dbt-locales.md) explains why this is dbt v2 OSS and why it only runs on demand.
