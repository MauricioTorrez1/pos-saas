# ADR 0119: La analítica lee el núcleo con un rol de solo lectura, y dbt arma los *marts*

Estado: Aceptada · Fecha: 2026-12-21 · Concreta F5-01 (ajustada) y F5-02. Se apoya en los ADR 0004 y 0035 (RLS por negocio), 0011 (dinero y cantidades en enteros), 0017 (dbt con DuckDB), 0046 (lo que la caja sincroniza), 0100 (devoluciones y cancelaciones), 0107 (mover una venta de día), 0114 (fuente intercambiable) y 0116 (ABC y lentos). Cambia el plan original de F5-01.

## Contexto
El plan decía que F5-01 consumiría eventos de Redpanda hacia DuckDB. En producción **no hay Redpanda** y no tiene capa gratuita; producción debe costar $0. Desde E1-82 la caja sincroniza sus ventas con el núcleo, así que los datos ya viven en el PostgreSQL de Supabase, protegidos con RLS por negocio. Hasta hoy la analítica solo leía una copia de `pos.db`.

## Decisiones

### Leer PostgreSQL directo, con un rol propio
- La analítica lee **directo del PostgreSQL del núcleo**. Redpanda queda como opción para después, si algún día el volumen o la latencia lo justifican.
- La migración **V33** crea el rol **`pos_analytics`**: `LOGIN`, sin superusuario, `NOBYPASSRLS`, `NOINHERIT`, sin crear bases ni roles, y **sin contraseña** (igual que `pos_app` en V2). Además: `default_transaction_read_only = on` y `statement_timeout = 60s`, para que una consulta pesada nunca ocupe la base gratuita.
- Solo tiene `SELECT` sobre lo que la analítica necesita: `sale`, `sale_line`, `sale_return`, `sale_return_line`, `sale_day_move`, `product`, `stock_receipt` y `stock_movement`, y sobre **tres columnas** de `sync_operation` (`tenant_id`, `op_id`, `occurred_at`), porque una devolución toma el momento de su operación. **Nunca** lee `raw_operation` ni tablas de clientes, usuarios o facturas. No hay privilegios por omisión: una tabla nueva es invisible hasta que una migración la otorgue a propósito. Una prueba del núcleo fija esa lista.
- La contraseña la fija el dueño **una vez**, con `ALTER ROLE pos_analytics PASSWORD ...`, como la de `pos_app` (paso 8 de `docs/despliegue-en-la-nube.md`).
- **Cada consulta** corre en una transacción `READ ONLY` que primero hace `set_config('app.tenant_id', <negocio>, true)`, exactamente como el núcleo. Sin ese valor RLS no muestra ninguna fila. Las consultas además filtran por `tenant_id` y `load_inventory` rechaza filas ajenas: tres cercas.

### F5-01: `PostgresSalesSource`
- Devuelve los **mismos *frames*** que `RegisterSqliteSource`: demanda diaria, ventas con su venta antes de IVA, catálogo con costo y libro de inventario por día. Se usa con `--source postgres://pos_analytics@host:5432/postgres` y la contraseña en `ANALYTICS_DB_PASSWORD`; **una URL con contraseña se rechaza** para que no quede en el historial ni en la lista de procesos.
- Mismas reglas que la caja: solo ventas cobradas (al núcleo solo llegan esas), **sin las devueltas completas** y restando las devoluciones parciales con la parte proporcional del subtotal redondeada a medio centavo con enteros (`div` sobre `numeric`). El día es el `to_date` del último movimiento de día (E1-74), si no el `business_date` (E1-60), si no el día local de `completed_at` con UTC−6 fijo.
- El libro de inventario es el mismo que usa la valuación del núcleo: entradas (`stock_receipt`) menos líneas vendidas en su momento de cobro, más líneas devueltas en el momento de su operación, más ajustes y mermas.
- Se usa `psycopg` 3 y no la extensión `postgres` de DuckDB, porque esa abre sus propias conexiones y no garantiza que `app.tenant_id` quede fijado en la transacción de cada consulta.
- **Prueba de paridad** con Testcontainers: la misma tienda sintética se escribe en un SQLite con la forma de la caja y en un PostgreSQL 16 con **todas las migraciones del núcleo**; los dos adaptadores devuelven *frames* idénticos para dos negocios. La misma prueba revisa que el rol no ve nada sin negocio fijado, que con un negocio solo ve el suyo aunque no filtre, y que no puede escribir ni leer `raw_operation` ni `app_user`. En CI corre con `REQUIRE_DOCKER=1`, así que no puede saltarse.

### Huecos de datos (lo que la caja no proyecta al núcleo)
| Dato | En la caja | En el núcleo | Cómo se degrada |
|------|-----------|--------------|-----------------|
| Costo capturado por el dueño | `product.unit_cost_e6` | Llega dentro de `product.created`, pero no se guarda en una tabla | Se usa el costo de la **última entrada** (`stock_receipt`); sin entrada el costo es **nulo** y el producto sale con `missing_cost`, nunca en cero |
| Existencia inicial al crear o importar | Movimiento `opening_balance` en el libro | Llega como `initialStock` en `product.created`, sin entrada en `stock_receipt` | La existencia puede salir menor o negativa (`negative_stock`); los reportes ya lo marcan |
| Producto de muestra | `is_sample` | No existe | Siempre `false`: las muestras no se sincronizan |
| Día de alta | `product.create` en la bitácora | `product.created_at` (cuando el núcleo lo guardó) | Puede ser unos días posterior al real si la caja sincronizó tarde |

La corrección es que el núcleo proyecte el costo y la existencia inicial de `product.created` a `product` y `stock_receipt`; queda como pendiente. La analítica **no** lee `raw_operation` para taparlo: le daría acceso a todos los payloads.

### F5-02: modelos de dbt
- *Staging*: `stg_sales` (día de la venta y si se canceló por devolución completa), `stg_sale_lines` (neto de devoluciones, con la venta devuelta redondeada igual que Python) y `stg_products`.
- *Marts*: `fct_product_daily_sales` (venta neta por negocio, producto, unidad y día), `dim_product` (catálogo con primer y último día de venta) y `tenant_daily_summary` (ventas, canceladas, productos y venta neta por negocio y día).
- Pruebas: `not_null`, llaves `unique` (por negocio, producto, unidad y día; por negocio y día), `relationships` (cada venta del *mart* tiene su producto; cada línea su venta) y `accepted_values` (unidades y estados), más tres pruebas unitarias con los casos difíciles.
- Las *seeds* `core_*` tienen la forma de las tablas del núcleo con la misma tienda sintética de la prueba de paridad, y se comprobó que el *mart* da exactamente lo mismo que `RegisterSqliteSource`.
- **Tercera fuente**: `DbtMartSource` lee `fct_product_daily_sales` y `dim_product` de la bodega DuckDB (`--source warehouse.duckdb`). Sirve al pronóstico; como los *marts* todavía no tienen libro de inventario, pedirle movimientos es un error y nunca una existencia en cero.
- Cargar los datos reales a la bodega es el paso siguiente: un extractor que, negocio por negocio y con este mismo rol, copie las tablas del núcleo a las tablas `core_*` que hoy llenan las *seeds*. Los modelos no cambian.

### Configuración
- CLI: `--source` acepta un `pos.db`, una bodega `.duckdb` o `postgres://...`.
- API: `ANALYTICS_SOURCE` con la misma forma (y `ANALYTICS_DB_PASSWORD`), o `ANALYTICS_REGISTER_DB` como antes. Una fuente mal formada responde 503.

## Consecuencias
- La analítica deja de depender de copias manuales de `pos.db` y sigue costando $0.
- La migración V33 dispara el workflow de despliegue del núcleo, que **espera la aprobación del dueño**.
- Hasta que el núcleo proyecte el costo capturado y la existencia inicial, los reportes desde el núcleo tendrán más productos `missing_cost` que desde la caja.
- Si el volumen crece, la misma interfaz `SalesSource` permite cambiar a Redpanda sin tocar los análisis.
