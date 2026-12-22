"""F5-17: the core's tables go into the dbt warehouse, and dbt builds the marts on them (ADR 0123).

The synthetic store of the parity test is written into a PostgreSQL with every core migration, extracted with the
read-only role into a DuckDB file, and `dbt build` runs on it. The mart must give the same sales as reading the core
directly. dbt only runs where it is installed (`uv sync --group dbt`); CI sets REQUIRE_DBT=1 so it never skips.
"""

import json
import os
import shutil
import subprocess
from pathlib import Path

import duckdb
import polars as pl
import psycopg
import pytest
from polars.testing import assert_frame_equal

from pos_analytics.assortment.cli import main as analytics_cli
from pos_analytics.forecast.postgres_source import PASSWORD_VARIABLE, PostgresSalesSource, conninfo_from_url
from pos_analytics.forecast.sources import SourceError
from pos_analytics.warehouse.extract import RAW_SCHEMA, RAW_TABLES, extract_tenants

# The container, the store and its tenants are the ones of the parity test.
from test_postgres_source import (  # noqa: F401 - core_database is a fixture used by name
    ANALYTICS_PASSWORD,
    TENANT_A,
    TENANT_B,
    CoreDatabase,
    core_database,
    synthetic_store,
)

DBT_PROJECT = Path(__file__).resolve().parents[1] / "dbt"
UNKNOWN_TENANT = "019a4c00-0000-7000-8000-00000000000c"


def conninfo(database: CoreDatabase) -> str:
    """The analytics role with its password from the environment, as the command line builds it."""
    return conninfo_from_url(database.analytics_url, {PASSWORD_VARIABLE: ANALYTICS_PASSWORD})


def raw_counts(warehouse: Path, tenant: str) -> dict[str, int]:
    """Rows of each raw table that belong to one tenant."""
    with duckdb.connect(str(warehouse), read_only=True) as duck:
        return {
            table.name: duck.execute(f"SELECT count(*) FROM {RAW_SCHEMA}.{table.name} WHERE tenant_id = ?", [tenant]).fetchone()[0]  # type: ignore[index]
            for table in RAW_TABLES
        }


def expected_counts(tenant: str) -> dict[str, int]:
    """Rows of each table the synthetic store has for one tenant."""
    store = synthetic_store()
    return {
        "product": sum(product.tenant == tenant for product in store.products),
        "sale": sum(sale.tenant == tenant for sale in store.sales),
        "sale_line": sum(len(sale.lines) for sale in store.sales if sale.tenant == tenant),
        "sale_return": sum(item.tenant == tenant for item in store.returns),
        "sale_return_line": sum(len(item.lines) for item in store.returns if item.tenant == tenant),
        "sale_day_move": sum(move.tenant == tenant for move in store.moves),
    }


def test_each_tenant_is_loaded_whole_and_alone(core_database: CoreDatabase, tmp_path: Path) -> None:
    warehouse = tmp_path / "warehouse.duckdb"

    summaries = extract_tenants(conninfo(core_database), warehouse, [TENANT_A])

    assert summaries[0].rows == expected_counts(TENANT_A)
    assert raw_counts(warehouse, TENANT_A) == expected_counts(TENANT_A)
    assert set(raw_counts(warehouse, TENANT_B).values()) == {0}  # never asked for: never there


def test_extracting_again_replaces_the_rows_and_never_doubles_them(core_database: CoreDatabase, tmp_path: Path) -> None:
    warehouse = tmp_path / "warehouse.duckdb"
    extract_tenants(conninfo(core_database), warehouse, [TENANT_A, TENANT_B])

    extract_tenants(conninfo(core_database), warehouse, [TENANT_A, TENANT_A])

    assert raw_counts(warehouse, TENANT_A) == expected_counts(TENANT_A)
    assert raw_counts(warehouse, TENANT_B) == expected_counts(TENANT_B)  # untouched by the second run
    with duckdb.connect(str(warehouse), read_only=True) as duck:
        logged = duck.execute(f"SELECT tenant_id FROM {RAW_SCHEMA}.extraction ORDER BY tenant_id").fetchall()
    assert logged == [(TENANT_A,), (TENANT_B,)]


def test_the_raw_tables_keep_the_typed_cost_and_utc_moments(core_database: CoreDatabase, tmp_path: Path) -> None:
    warehouse = tmp_path / "warehouse.duckdb"
    extract_tenants(conninfo(core_database), warehouse, [TENANT_A])

    with duckdb.connect(str(warehouse), read_only=True) as duck:
        cable = duck.execute(
            f"SELECT unit_cost_e6, created_at::text FROM {RAW_SCHEMA}.product WHERE name = 'Cable'"
        ).fetchone()
        nails = duck.execute(f"SELECT unit_cost_e6 FROM {RAW_SCHEMA}.product WHERE name = 'Clavo'").fetchone()

    assert cable == (2_800_000, "2026-02-21 05:30:00")
    assert nails == (None,)  # never zero


def test_a_tenant_without_rows_loads_empty_tables(core_database: CoreDatabase, tmp_path: Path) -> None:
    warehouse = tmp_path / "warehouse.duckdb"

    summaries = extract_tenants(conninfo(core_database), warehouse, [UNKNOWN_TENANT])

    assert set(summaries[0].rows.values()) == {0}


def test_a_failed_read_keeps_the_rows_of_the_last_good_run(core_database: CoreDatabase, tmp_path: Path) -> None:
    warehouse = tmp_path / "warehouse.duckdb"
    extract_tenants(conninfo(core_database), warehouse, [TENANT_A])
    wrong = conninfo_from_url(core_database.analytics_url, {PASSWORD_VARIABLE: "wrong"})

    with pytest.raises(SourceError) as failure:
        extract_tenants(wrong, warehouse, [TENANT_A])

    assert "wrong" not in str(failure.value)
    assert raw_counts(warehouse, TENANT_A) == expected_counts(TENANT_A)


def test_a_tenant_that_is_not_a_uuid_or_no_tenant_is_refused(tmp_path: Path) -> None:
    with pytest.raises(SourceError, match="UUID"):
        extract_tenants("postgresql://nowhere/pos", tmp_path / "w.duckdb", ["not-a-uuid"])
    with pytest.raises(SourceError, match="at least one"):
        extract_tenants("postgresql://nowhere/pos", tmp_path / "w.duckdb", [])


def test_the_command_line_takes_the_password_from_the_environment_only(
    core_database: CoreDatabase, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    warehouse = tmp_path / "warehouse.duckdb"
    with_password = core_database.analytics_url.replace("pos_analytics@", f"pos_analytics:{ANALYTICS_PASSWORD}@")
    assert analytics_cli(["extract", "--tenant", TENANT_A, "--source", with_password, "--warehouse", str(warehouse)]) == 2
    assert PASSWORD_VARIABLE in capsys.readouterr().err

    monkeypatch.setenv(PASSWORD_VARIABLE, ANALYTICS_PASSWORD)
    code = analytics_cli(["extract", "--tenant", TENANT_A, "--tenant", TENANT_B, "--source", core_database.analytics_url,
                          "--warehouse", str(warehouse)])

    assert code == 0
    body = json.loads(capsys.readouterr().out)
    assert [item["tenant_id"] for item in body] == [TENANT_A, TENANT_B]
    assert body[0]["rows"] == expected_counts(TENANT_A)


# dbt on the extracted data ---------------------------------------------------------------------------------------


def dbt_executable() -> str:
    """The dbt command line, or skip when it is not installed here (it is in the dbt image and in CI)."""
    found = shutil.which("dbt")
    if found is None:
        if os.environ.get("REQUIRE_DBT") == "1":
            pytest.fail("REQUIRE_DBT=1 but dbt is not installed; run uv sync --group dbt")
        pytest.skip("dbt is not installed; run uv sync --group dbt")
    return found


def test_dbt_builds_the_marts_on_the_extracted_data_and_they_match_the_core(
    core_database: CoreDatabase, tmp_path: Path
) -> None:
    dbt = dbt_executable()
    warehouse = tmp_path / "warehouse.duckdb"
    extract_tenants(conninfo(core_database), warehouse, [TENANT_A, TENANT_B])
    environment = {
        **os.environ,
        "DUCKDB_PATH": str(warehouse),
        "DBT_PROFILES_DIR": str(DBT_PROJECT),
        "DBT_TARGET_PATH": str(tmp_path / "target"),
        "DBT_LOG_PATH": str(tmp_path / "logs"),
        "DBT_ENGINE_SEND_ANONYMOUS_USAGE_STATS": "false",
        "DBT_DISABLE_VERSION_CHECK": "true",
    }

    # The seeds stay out: the data is the extracted one. The unit tests already ran on the seeds.
    built = subprocess.run(  # noqa: S603 - a fixed command line, no shell
        [dbt, "build", "--project-dir", str(DBT_PROJECT), "--vars", "{core_data: extracted}",
         "--exclude", "resource_type:seed", "resource_type:unit_test"],
        env=environment, capture_output=True, text=True, timeout=600, check=False,
    )

    assert built.returncode == 0, built.stdout[-4000:] + built.stderr[-2000:]
    source = PostgresSalesSource.from_url(core_database.analytics_url, {PASSWORD_VARIABLE: ANALYTICS_PASSWORD})
    with duckdb.connect(str(warehouse), read_only=True) as duck:
        rows = duck.execute(
            "SELECT tenant_id, product_id, unit, day, quantity_milli, revenue_cents FROM fct_product_daily_sales"
        ).fetchall()
    mart = pl.DataFrame(rows, schema=["tenant_id", "product_id", "unit", "day", "quantity_milli", "revenue_cents"], orient="row")
    for tenant in (TENANT_A, TENANT_B):
        expected = source.sold_lines(tenant)
        got = mart.filter(pl.col("tenant_id") == tenant).select(expected.columns).cast(dict(expected.schema))
        assert_frame_equal(got.sort(got.columns), expected.sort(expected.columns))


def test_the_extraction_never_writes_to_the_core(core_database: CoreDatabase) -> None:
    with psycopg.connect(conninfo(core_database)) as connection, connection.cursor() as cursor:
        cursor.execute("SELECT has_table_privilege('pos_analytics', 'product', 'INSERT')")
        assert cursor.fetchone() == (False,)
