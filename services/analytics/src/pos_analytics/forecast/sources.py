"""Where the sales of one tenant come from.

Every adapter answers the same question, the demand of one tenant per product and local day, and filters by
`tenant_id` itself: a caller never receives rows of another business, even from a file that holds several.
"""

from pathlib import Path
from typing import Final, Protocol

import duckdb
import polars as pl

DEMAND_SCHEMA: Final = {
    "tenant_id": pl.String,
    "product_id": pl.String,
    "unit": pl.String,
    "day": pl.Date,
    "quantity_milli": pl.Int64,
}

# Mexico City has kept UTC-6 all year since 2022, the same fixed offset the register uses for its business days.
MEXICO_CITY_UTC_OFFSET_HOURS: Final = -6


class SourceError(Exception):
    """The source could not be read, or it is not a register database."""


class SalesSource(Protocol):
    """Anything that can give the demand of one tenant."""

    kind: str

    def daily_demand(self, tenant_id: str) -> pl.DataFrame:
        """Read the demand of one tenant.

        Args:
            tenant_id: The business whose sales are read. Rows of any other business are never returned.

        Returns:
            One row per product, unit and local day, with the columns of `DEMAND_SCHEMA`. `quantity_milli` is the sold
            quantity in thousandths of the unit, net of returns, and always positive.
        """
        ...


class FrameSalesSource:
    """Demand already in memory, for tests and for adapters that load a whole table first (such as the dbt marts)."""

    kind = "frame"

    def __init__(self, demand: pl.DataFrame) -> None:
        """Wrap a frame of demand.

        Args:
            demand: Rows with the columns of `DEMAND_SCHEMA`, of one or many tenants.
        """
        self._demand = demand.select(list(DEMAND_SCHEMA)).cast(DEMAND_SCHEMA)

    def daily_demand(self, tenant_id: str) -> pl.DataFrame:
        """Keep only the rows of one tenant.

        Args:
            tenant_id: The business whose sales are read.

        Returns:
            The rows of that tenant only.
        """
        return self._demand.filter(pl.col("tenant_id") == tenant_id)


# A sale counts on its latest move to another day (E1-74), else on the business day it was captured for (E1-60),
# else on when it was charged: the same moment the register's reports use.
_MOMENT_WITH_MOVES = "coalesce(dc.business_at, s.business_at, s.resolved_at)"
_MOMENT_WITHOUT_MOVES = "coalesce(s.business_at, s.resolved_at)"

_DEMAND_SQL = """
WITH refunded AS (
    SELECT r.sale_id, sum(r.total_cents) AS total_cents
    FROM reg.sale_return r
    WHERE r.tenant_id = $tenant
    GROUP BY r.sale_id
), returned AS (
    SELECT rl.sale_line_id, sum(rl.quantity_milli) AS quantity_milli
    FROM reg.sale_return_line rl
    WHERE rl.tenant_id = $tenant
    GROUP BY rl.sale_line_id
), counted_sale AS (
    SELECT s.id, {moment} AS moment
    FROM reg.sale s
    LEFT JOIN refunded f ON f.sale_id = s.id
    {moves_join}
    WHERE s.tenant_id = $tenant
      AND s.status = 'completed'
      AND coalesce(f.total_cents, 0) < s.total_cents
)
SELECT
    sl.tenant_id,
    sl.product_id,
    sl.unit,
    CAST(strptime(substr(cs.moment, 1, 19), '%Y-%m-%dT%H:%M:%S') + to_hours(CAST($offset AS BIGINT)) AS DATE) AS day,
    CAST(sum(sl.quantity_milli - coalesce(rt.quantity_milli, 0)) AS BIGINT) AS quantity_milli
FROM reg.sale_line sl
JOIN counted_sale cs ON cs.id = sl.sale_id
LEFT JOIN returned rt ON rt.sale_line_id = sl.id
WHERE sl.tenant_id = $tenant
GROUP BY ALL
HAVING sum(sl.quantity_milli - coalesce(rt.quantity_milli, 0)) > 0
ORDER BY day, sl.product_id
"""


class RegisterSqliteSource:
    """Reads a copy of the register's SQLite database through DuckDB's sqlite extension, read-only.

    Only completed sales count. A sale given back whole is a cancelled sale (ADRs 0061 and 0100) and is never demand;
    the quantities of partial returns are subtracted from their lines. Sales abandoned before being charged
    (`status = 'cancelled'`) never count.
    """

    kind = "register_sqlite"

    def __init__(self, path: Path, utc_offset_hours: int = MEXICO_CITY_UTC_OFFSET_HOURS) -> None:
        """Point at a register database.

        Args:
            path: The SQLite file, usually a copy of `pos.db`. It is opened read-only and never changed.
            utc_offset_hours: Offset of the business's local time, which decides the day of a sale.
        """
        self._path = path
        self._utc_offset_hours = utc_offset_hours

    def daily_demand(self, tenant_id: str) -> pl.DataFrame:
        """Read the demand of one tenant from the register database.

        Args:
            tenant_id: The business whose sales are read.

        Returns:
            The demand per product, unit and local day, with the columns of `DEMAND_SCHEMA`.

        Raises:
            SourceError: When the file is missing or is not a register database.
        """
        if not self._path.is_file():
            raise SourceError(f"the register database does not exist: {self._path.name}")
        with duckdb.connect() as connection:
            try:
                connection.execute("ATTACH ? AS reg (TYPE sqlite, READ_ONLY)", [str(self._path)])
                tables = _register_tables(connection)
            except duckdb.Error as error:
                raise SourceError("the file is not a readable SQLite database") from error
            missing = {"sale", "sale_line", "sale_return", "sale_return_line"} - tables
            if missing:
                raise SourceError(f"not a register database, missing tables: {', '.join(sorted(missing))}")
            rows = connection.execute(
                _demand_sql(has_moves="sale_day_current" in tables),
                {"tenant": tenant_id, "offset": self._utc_offset_hours},
            ).fetchall()
        return pl.DataFrame(rows, schema=DEMAND_SCHEMA, orient="row")


def _register_tables(connection: duckdb.DuckDBPyConnection) -> set[str]:
    """List the tables of the attached register database."""
    rows = connection.execute("SELECT table_name FROM duckdb_tables() WHERE database_name = 'reg'").fetchall()
    return {row[0] for row in rows}


def _demand_sql(*, has_moves: bool) -> str:
    """Build the demand query, with the moves of sales between days when the schema has them (migration 39)."""
    if has_moves:
        return _DEMAND_SQL.format(
            moment=_MOMENT_WITH_MOVES, moves_join="LEFT JOIN reg.sale_day_current dc ON dc.sale_id = s.id"
        )
    return _DEMAND_SQL.format(moment=_MOMENT_WITHOUT_MOVES, moves_join="")
