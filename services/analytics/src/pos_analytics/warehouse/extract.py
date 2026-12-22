"""Copies the core's tables of some businesses into the dbt warehouse (F5-17, ADR 0123).

Each business is read in one READ ONLY, REPEATABLE READ transaction that pins `app.tenant_id` exactly like the core,
with the read-only role `pos_analytics` (ADR 0119), so its six tables come from the same snapshot and row-level
security shows that business and nothing else. Its rows then replace the ones it had in the `core_raw` schema of
the DuckDB warehouse, in one DuckDB transaction: running the extraction twice leaves the same warehouse, and a
failure leaves the business as it was. The columns are the ones of the `core_*` seeds, so the dbt models are the
same for synthetic and real data.
"""

import tempfile
import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Final

import duckdb
import polars as pl
import psycopg

from pos_analytics.forecast.postgres_source import tenant_uuid
from pos_analytics.forecast.sources import SourceError

RAW_SCHEMA: Final = "core_raw"
# dbt runs its own DuckDB driver, older than the Python package: a new warehouse is written in a storage format both
# can read. An existing file keeps the format it has.
WAREHOUSE_STORAGE_VERSION: Final = "v1.4.0"

# The Polars type of each DuckDB column type the raw tables use.
_POLARS_TYPES: Final = {"VARCHAR": pl.String, "BIGINT": pl.Int64, "DATE": pl.Date, "TIMESTAMP": pl.Datetime("us")}


@dataclass(frozen=True)
class RawTable:
    """One table of the warehouse: its DuckDB columns and the query that reads it from the core.

    Every query filters by tenant too, as a second fence after row-level security, and turns moments into UTC
    timestamps without a zone, the way the seeds keep them.
    """

    name: str
    columns: tuple[tuple[str, str], ...]
    sql: str


def _utc(column: str) -> str:
    return f"({column} AT TIME ZONE 'UTC')"


RAW_TABLES: Final = (
    RawTable(
        "product",
        (("tenant_id", "VARCHAR"), ("product_id", "VARCHAR"), ("name", "VARCHAR"), ("unit", "VARCHAR"),
         ("status", "VARCHAR"), ("created_at", "TIMESTAMP"), ("unit_cost_e6", "BIGINT")),
        # A deleted product is inactive for analytics: it is never for sale again.
        f"""SELECT tenant_id::text, id::text, name, unit,
                   CASE WHEN deleted_at IS NULL THEN status ELSE 'inactive' END, {_utc("created_at")}, unit_cost_e6
            FROM product WHERE tenant_id = %(tenant)s ORDER BY id""",
    ),
    RawTable(
        "sale",
        (("tenant_id", "VARCHAR"), ("sale_id", "VARCHAR"), ("completed_at", "TIMESTAMP"), ("business_date", "DATE"),
         ("subtotal_cents", "BIGINT"), ("tax_cents", "BIGINT"), ("total_cents", "BIGINT")),
        f"""SELECT tenant_id::text, id::text, {_utc("completed_at")}, business_date, subtotal_cents, tax_cents, total_cents
            FROM sale WHERE tenant_id = %(tenant)s ORDER BY id""",
    ),
    RawTable(
        "sale_line",
        (("tenant_id", "VARCHAR"), ("sale_line_id", "VARCHAR"), ("sale_id", "VARCHAR"), ("product_id", "VARCHAR"),
         ("unit", "VARCHAR"), ("quantity_milli", "BIGINT"), ("subtotal_cents", "BIGINT")),
        """SELECT tenant_id::text, id::text, sale_id::text, product_id::text, unit, quantity_milli, subtotal_cents
           FROM sale_line WHERE tenant_id = %(tenant)s ORDER BY id""",
    ),
    RawTable(
        "sale_return",
        (("tenant_id", "VARCHAR"), ("return_id", "VARCHAR"), ("sale_id", "VARCHAR"), ("total_cents", "BIGINT"),
         ("occurred_at", "TIMESTAMP")),
        # A return has no time of its own: it takes the moment of its operation, else the moment it arrived.
        f"""SELECT h.tenant_id::text, h.id::text, h.sale_id::text, h.total_cents,
                   {_utc("coalesce(o.occurred_at, h.received_at)")}
            FROM sale_return h
            LEFT JOIN sync_operation o ON o.tenant_id = h.tenant_id AND o.op_id = h.op_id
            WHERE h.tenant_id = %(tenant)s ORDER BY h.id""",
    ),
    RawTable(
        "sale_return_line",
        (("tenant_id", "VARCHAR"), ("return_line_id", "VARCHAR"), ("return_id", "VARCHAR"), ("sale_line_id", "VARCHAR"),
         ("quantity_milli", "BIGINT")),
        """SELECT tenant_id::text, id::text, return_id::text, sale_line_id::text, quantity_milli
           FROM sale_return_line WHERE tenant_id = %(tenant)s ORDER BY id""",
    ),
    RawTable(
        "sale_day_move",
        (("tenant_id", "VARCHAR"), ("move_id", "VARCHAR"), ("sale_id", "VARCHAR"), ("from_date", "DATE"),
         ("to_date", "DATE"), ("occurred_at", "TIMESTAMP")),
        f"""SELECT tenant_id::text, id::text, sale_id::text, from_date, to_date, {_utc("occurred_at")}
            FROM sale_day_move WHERE tenant_id = %(tenant)s ORDER BY id""",
    ),
)


@dataclass(frozen=True)
class TenantExtraction:
    """What was loaded for one business: the rows of each table and when."""

    tenant_id: str
    rows: dict[str, int]
    extracted_at: datetime


def extract_tenants(
    conninfo: str, warehouse: Path, tenant_ids: Sequence[str], connect_timeout_seconds: int = 10
) -> list[TenantExtraction]:
    """Load the core's tables of each business into the warehouse, replacing what it had there.

    Args:
        conninfo: The connection string of the core with the `pos_analytics` role, password included when needed.
        warehouse: The DuckDB file dbt builds; it is created when missing.
        tenant_ids: The businesses to load, each a UUID; repeated ones are loaded once.
        connect_timeout_seconds: How long to wait for the core before giving up.

    Returns:
        One summary per business, in the order given.

    Raises:
        SourceError: When a tenant is not a UUID, no tenant is given, or the core cannot be read. Businesses loaded
            before the failure stay loaded; the failing one keeps its previous rows.
    """
    tenants = list(dict.fromkeys(tenant_uuid(tenant) for tenant in tenant_ids))
    if not tenants:
        raise SourceError("name at least one tenant to extract")
    warehouse.parent.mkdir(parents=True, exist_ok=True)
    summaries = []
    with duckdb.connect(str(warehouse), config={"storage_compatibility_version": WAREHOUSE_STORAGE_VERSION}) as duck:
        _create_raw_tables(duck)
        for tenant in tenants:
            frames = _read_tenant(conninfo, tenant, connect_timeout_seconds)
            summaries.append(_replace_tenant(duck, tenant, frames))
    return summaries


def _create_raw_tables(duck: duckdb.DuckDBPyConnection) -> None:
    duck.execute(f"CREATE SCHEMA IF NOT EXISTS {RAW_SCHEMA}")
    for table in RAW_TABLES:
        columns = ", ".join(f"{name} {kind}" for name, kind in table.columns)
        duck.execute(f"CREATE TABLE IF NOT EXISTS {RAW_SCHEMA}.{table.name} ({columns})")
    duck.execute(
        f"""CREATE TABLE IF NOT EXISTS {RAW_SCHEMA}.extraction
            (tenant_id VARCHAR PRIMARY KEY, extracted_at TIMESTAMP, rows_by_table VARCHAR)"""
    )


def _read_tenant(conninfo: str, tenant: uuid.UUID, connect_timeout_seconds: int) -> dict[str, pl.DataFrame]:
    """Read the six tables of one business from one snapshot of the core."""
    try:
        with psycopg.connect(conninfo, connect_timeout=connect_timeout_seconds) as connection:
            connection.read_only = True
            connection.isolation_level = psycopg.IsolationLevel.REPEATABLE_READ
            with connection.transaction():
                connection.execute("SELECT set_config('app.tenant_id', %s, true)", [str(tenant)])
                return {
                    table.name: pl.DataFrame(
                        connection.execute(table.sql, {"tenant": tenant}).fetchall(),
                        schema={name: _POLARS_TYPES[kind] for name, kind in table.columns},
                        orient="row",
                    )
                    for table in RAW_TABLES
                }
    except psycopg.Error as error:
        # The driver's message names the host and the role, never the password.
        first_line = str(error).strip().splitlines()[0] if str(error).strip() else type(error).__name__
        raise SourceError(f"the core database could not be read: {first_line}") from error


def _replace_tenant(
    duck: duckdb.DuckDBPyConnection, tenant: uuid.UUID, frames: dict[str, pl.DataFrame]
) -> TenantExtraction:
    """Swap the rows of one business in one DuckDB transaction, so a failure leaves the old ones."""
    tenant_text = str(tenant)
    extracted_at = datetime.now(UTC)
    with tempfile.TemporaryDirectory(prefix="pos-extract-") as scratch:
        return _swap(duck, tenant_text, frames, extracted_at, Path(scratch))


def _swap(
    duck: duckdb.DuckDBPyConnection, tenant_text: str, frames: dict[str, pl.DataFrame], extracted_at: datetime,
    scratch: Path,
) -> TenantExtraction:
    """Each frame goes through a Parquet file, which Polars writes and DuckDB reads without any other library."""
    rows = {}
    duck.execute("BEGIN TRANSACTION")
    try:
        for table in RAW_TABLES:
            frame = frames[table.name]
            stray = frame.filter(pl.col("tenant_id") != tenant_text).height
            if stray:
                # Row-level security and the filter both failed: never mix businesses in the warehouse.
                raise SourceError(f"the core returned {stray} rows of another tenant in {table.name}")
            duck.execute(f"DELETE FROM {RAW_SCHEMA}.{table.name} WHERE tenant_id = ?", [tenant_text])
            if frame.height:
                parquet = scratch / f"{table.name}.parquet"
                frame.write_parquet(parquet)
                columns = ", ".join(name for name, _ in table.columns)
                casts = ", ".join(f"CAST({name} AS {kind})" for name, kind in table.columns)
                duck.execute(
                    f"INSERT INTO {RAW_SCHEMA}.{table.name} ({columns}) SELECT {casts} FROM read_parquet(?)", [str(parquet)]
                )
            rows[table.name] = frame.height
        duck.execute(f"DELETE FROM {RAW_SCHEMA}.extraction WHERE tenant_id = ?", [tenant_text])
        duck.execute(
            f"INSERT INTO {RAW_SCHEMA}.extraction VALUES (?, ?, ?)",
            [tenant_text, extracted_at.replace(tzinfo=None), ",".join(f"{name}={count}" for name, count in rows.items())],
        )
        duck.execute("COMMIT")
    except Exception:
        duck.execute("ROLLBACK")
        raise
    return TenantExtraction(tenant_text, rows, extracted_at)
