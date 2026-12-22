# ADR 0123: Extractor del núcleo a la bodega de dbt

Estado: Aceptada · Fecha: 2026-12-21 · Concreta F5-17, el «paso siguiente» del ADR 0119. Se apoya en los ADR 0017 (dbt con DuckDB), 0119 (rol `pos_analytics` y *marts*) y 0121 (costo tecleado en el núcleo).

## Contexto
Los modelos de dbt (ADR 0119) solo corrían sobre *seeds* sintéticas `core_*`. Para que `dbt build` dé cifras reales falta copiar las tablas del núcleo a la bodega DuckDB, sin abrir otra puerta a la base: con el mismo rol de solo lectura y RLS, y sin que la contraseña quede en la línea de comandos.

## Decisiones

### El comando
```
ANALYTICS_DB_PASSWORD=... pos-analytics extract --tenant <uuid> [--tenant <uuid> ...] \
    --source postgres://pos_analytics@host:5432/postgres --warehouse warehouse.duckdb
```
- La contraseña sale **solo** de `ANALYTICS_DB_PASSWORD`; una URL con contraseña se rechaza (la misma función `conninfo_from_url` que usa `PostgresSalesSource`).
- Los negocios se nombran con `--tenant`: el rol no puede listar negocios (RLS) y así nadie carga uno por accidente. Uno repetido se carga una vez.
- Imprime, por negocio, cuántas filas cargó de cada tabla y cuándo.

### Lectura: una foto por negocio
- Cada negocio se lee en **una** transacción `READ ONLY` y `REPEATABLE READ` que fija `app.tenant_id` como el núcleo, así las seis tablas salen de la misma foto aunque la caja esté sincronizando. Cada consulta además filtra por `tenant_id`, y si llegara una fila de otro negocio el extractor se detiene sin escribir: tres cercas, como en el ADR 0119.
- Tablas: `product` (con `unit_cost_e6`; un producto borrado sale `inactive`), `sale`, `sale_line`, `sale_return` (con el momento de su operación), `sale_return_line` y `sale_day_move`, con **las mismas columnas que las *seeds*** y los momentos en UTC sin zona.

### Escritura: reemplazar un negocio de golpe
- Las tablas viven en el esquema `core_raw` de la bodega. Las filas de un negocio se **borran y se vuelven a insertar en una sola transacción de DuckDB**: correr el extractor dos veces deja la misma bodega, y si falla a la mitad el negocio conserva lo que tenía. `core_raw.extraction` guarda cuándo se cargó cada negocio y cuántas filas.
- Los datos pasan de Polars a DuckDB por un Parquet temporal, que los dos manejan sin `pyarrow`: ninguna dependencia nueva.
- dbt corre su propio DuckDB, más viejo que el paquete de Python: una bodega nueva se escribe con `storage_compatibility_version = v1.4.0` para que los dos la lean.

### dbt, mismos modelos
- Los modelos de *staging* leen con el *macro* `core_table('<tabla>')`: con la variable por omisión `core_data: seeds` es la *seed* `core_<tabla>`; con `--vars '{core_data: extracted}'` es la fuente `core_raw.<tabla>`. Los modelos y sus pruebas no cambian.
- Para datos reales: `dbt build --vars '{core_data: extracted}' --exclude resource_type:seed resource_type:unit_test` (las pruebas unitarias ya corrieron sobre las *seeds*).
- `stg_products` suma `unit_cost_e6` (ADR 0121); la *seed* de producto lo trae.

### Pruebas
- `tests/test_extract.py`: PostgreSQL 16 con Testcontainers y todas las migraciones del núcleo, la misma tienda sintética de la prueba de paridad, extracción con `pos_analytics`, y `dbt build` sobre la bodega. El *mart* `fct_product_daily_sales` debe dar exactamente lo mismo que `PostgresSalesSource.sold_lines` para los dos negocios. También: reextraer no duplica, un negocio no pedido no aparece, una contraseña mala no la muestra y conserva lo anterior.
- En CI el job de Python instala el grupo `dbt` y corre con `REQUIRE_DOCKER=1` y `REQUIRE_DBT=1`, así que esta prueba no puede saltarse.

## Alternativas descartadas
- **La extensión `postgres` de DuckDB o `dbt-postgres` directo al núcleo:** abren sus propias conexiones y no garantizan fijar `app.tenant_id` en cada transacción (ADR 0119); además pondrían consultas pesadas sobre la base gratuita en cada corrida de dbt.
- **Copia incremental por fecha:** las devoluciones y los movimientos de día cambian ventas viejas; con el volumen de una tlapalería, recargar el negocio completo es simple, correcto y tarda segundos.

## Consecuencias
- `dbt build` corre sobre datos reales sin tocar los modelos y sigue costando $0: la bodega es un archivo.
- El reentrenamiento semanal (F5-18) puede leer la bodega o el núcleo; el extractor queda listo para cuando los *marts* alimenten tableros.
- No hay migración del núcleo: este cambio no dispara el Deploy.
