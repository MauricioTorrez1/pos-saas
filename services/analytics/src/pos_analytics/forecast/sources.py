"""Where the sales of one tenant come from.

Every adapter answers the same question, the demand of one tenant per product and local day, and filters by
`tenant_id` itself: a caller never receives rows of another business, even from a file that holds several.
"""

from collections.abc import Callable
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

PRODUCT_SCHEMA: Final = {
    "tenant_id": pl.String,
    "product_id": pl.String,
    "unit": pl.String,
    "unit_cost_e6": pl.Int64,
    "is_active": pl.Boolean,
    "is_sample": pl.Boolean,
    "created_day": pl.Date,
}

MOVEMENT_SCHEMA: Final = {
    "tenant_id": pl.String,
    "product_id": pl.String,
    "day": pl.Date,
    "quantity_milli": pl.Int64,
}

SOLD_SCHEMA: Final = {**DEMAND_SCHEMA, "revenue_cents": pl.Int64}

# One row per product of one ticket (F5-04, ADR 0134): the same net quantities and revenue as `SOLD_SCHEMA`, kept apart
# per sale so the analysis can tell which products were bought together.
BASKET_SCHEMA: Final = {
    "tenant_id": pl.String,
    "sale_id": pl.String,
    "product_id": pl.String,
    "unit": pl.String,
    "day": pl.Date,
    "quantity_milli": pl.Int64,
    "revenue_cents": pl.Int64,
}

# The ticket lines again, with the promotion rule that priced each line, or null (F5-09, ADR 0143). The register
# writes it as `sale_line.promotion_rule_id` once checkout applies promotions (F3-14); before that the column does
# not exist and `promotion_lines` raises `PromotionDataUnavailable`.
PROMOTION_RULE_COLUMN: Final = "promotion_rule_id"
PROMOTION_LINE_SCHEMA: Final = {**BASKET_SCHEMA, PROMOTION_RULE_COLUMN: pl.String}

# Mexico City has kept UTC-6 all year since 2022, the same fixed offset the register uses for its business days.
MEXICO_CITY_UTC_OFFSET_HOURS: Final = -6


class SourceError(Exception):
    """The source could not be read, or it is not a register database."""


class PromotionDataUnavailable(Exception):
    """The sales carry no promotion rule yet: the register predates F3-14, or the source does not read them."""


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
    sl.tenant_id,{sale_column}
    sl.product_id,
    sl.unit,
    CAST(strptime(substr(cs.moment, 1, 19), '%Y-%m-%dT%H:%M:%S') + to_hours(CAST($offset AS BIGINT)) AS DATE) AS day,
    CAST(sum(sl.quantity_milli - coalesce(rt.quantity_milli, 0)) AS BIGINT) AS quantity_milli{revenue}
FROM reg.sale_line sl
JOIN counted_sale cs ON cs.id = sl.sale_id
LEFT JOIN returned rt ON rt.sale_line_id = sl.id
WHERE sl.tenant_id = $tenant
GROUP BY ALL
HAVING sum(sl.quantity_milli - coalesce(rt.quantity_milli, 0)) > 0
ORDER BY day, sl.product_id{sale_order}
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
        rows = self._fetch(
            tenant_id, _SALES_TABLES, lambda tables: _demand_sql(has_moves="sale_day_current" in tables)
        )
        return pl.DataFrame(rows, schema=DEMAND_SCHEMA, orient="row")

    def products(self, tenant_id: str) -> pl.DataFrame:
        """Read the catalog of one tenant with the cost the register would use today.

        The cost the owner typed wins; without one, the last cost the ledger recorded, as the register's margin report
        does (E1-76). A product with neither keeps a null cost: it is never valued at zero.

        Args:
            tenant_id: The business whose products are read.

        Returns:
            One row per product with the columns of `PRODUCT_SCHEMA`.

        Raises:
            SourceError: When the file is missing or is not a register database.
        """
        rows = self._fetch(tenant_id, {"product", "stock_movement"}, lambda tables: _products_sql(has_audit="audit_log" in tables))
        return pl.DataFrame(rows, schema=PRODUCT_SCHEMA, orient="row")

    def stock_movements(self, tenant_id: str) -> pl.DataFrame:
        """Read the inventory ledger of one tenant, added up per product and local day.

        Args:
            tenant_id: The business whose ledger is read.

        Returns:
            One row per product and day with the columns of `MOVEMENT_SCHEMA`; the stock is their running sum.

        Raises:
            SourceError: When the file is missing or is not a register database.
        """
        rows = self._fetch(tenant_id, {"stock_movement"}, lambda _tables: _MOVEMENTS_SQL)
        return pl.DataFrame(rows, schema=MOVEMENT_SCHEMA, orient="row")

    def sold_lines(self, tenant_id: str) -> pl.DataFrame:
        """Read what one tenant sold per product and local day, with its revenue before VAT.

        The same sales count as in `daily_demand`. A partial return subtracts its quantity and the matching share of
        the line's subtotal.

        Args:
            tenant_id: The business whose sales are read.

        Returns:
            One row per product, unit and day with the columns of `SOLD_SCHEMA`.

        Raises:
            SourceError: When the file is missing or is not a register database.
        """
        rows = self._fetch(
            tenant_id, _SALES_TABLES, lambda tables: _sold_sql(has_moves="sale_day_current" in tables)
        )
        return pl.DataFrame(rows, schema=SOLD_SCHEMA, orient="row")

    def basket_lines(self, tenant_id: str) -> pl.DataFrame:
        """Read what one tenant sold per ticket and product, net of returns, with its revenue before VAT.

        The same sales and returns count as in `sold_lines`; a product given back whole leaves its ticket.

        Args:
            tenant_id: The business whose tickets are read.

        Returns:
            One row per sale and product with the columns of `BASKET_SCHEMA`.

        Raises:
            SourceError: When the file is missing or is not a register database.
        """
        rows = self._fetch(
            tenant_id, _SALES_TABLES, lambda tables: _sold_sql(has_moves="sale_day_current" in tables, by_sale=True)
        )
        return pl.DataFrame(rows, schema=BASKET_SCHEMA, orient="row")

    def promotion_lines(self, tenant_id: str) -> pl.DataFrame:
        """Read the net ticket lines of one tenant with the promotion rule that priced each line.

        The same sales and returns count as in `basket_lines`; a ticket with the same product under two rules keeps
        one row per rule.

        Args:
            tenant_id: The business whose tickets are read.

        Returns:
            One row per sale, product and rule with the columns of `PROMOTION_LINE_SCHEMA`.

        Raises:
            SourceError: When the file is missing or is not a register database.
            PromotionDataUnavailable: When `sale_line` has no `promotion_rule_id` yet.
        """

        def build_sql(tables: set[str]) -> str:
            return _sold_sql(has_moves="sale_day_current" in tables, by_sale=True, with_promotion=True)

        if not self._has_promotion_column():
            raise PromotionDataUnavailable("the register's sale lines carry no promotion rule yet (F3-14)")
        rows = self._fetch(tenant_id, _SALES_TABLES, build_sql)
        return pl.DataFrame(rows, schema=PROMOTION_LINE_SCHEMA, orient="row")

    def _has_promotion_column(self) -> bool:
        """Whether the register's `sale_line` already records the promotion rule of each line."""
        if not self._path.is_file():
            raise SourceError(f"the register database does not exist: {self._path.name}")
        with duckdb.connect() as connection:
            try:
                connection.execute("ATTACH ? AS reg (TYPE sqlite, READ_ONLY)", [str(self._path)])
                rows = connection.execute(
                    "SELECT column_name FROM duckdb_columns() WHERE database_name = 'reg' AND table_name = 'sale_line'"
                ).fetchall()
            except duckdb.Error as error:
                raise SourceError("the file is not a readable SQLite database") from error
        return PROMOTION_RULE_COLUMN in {row[0] for row in rows}

    def _fetch(self, tenant_id: str, required: set[str], build_sql: Callable[[set[str]], str]) -> list[tuple[object, ...]]:
        """Run one query of one tenant against the register database, read-only."""
        if not self._path.is_file():
            raise SourceError(f"the register database does not exist: {self._path.name}")
        with duckdb.connect() as connection:
            try:
                connection.execute("ATTACH ? AS reg (TYPE sqlite, READ_ONLY)", [str(self._path)])
                tables = _register_tables(connection)
            except duckdb.Error as error:
                raise SourceError("the file is not a readable SQLite database") from error
            missing = required - tables
            if missing:
                raise SourceError(f"not a register database, missing tables: {', '.join(sorted(missing))}")
            return connection.execute(
                build_sql(tables), {"tenant": tenant_id, "offset": self._utc_offset_hours}
            ).fetchall()


_SALES_TABLES: Final = frozenset({"sale", "sale_line", "sale_return", "sale_return_line"})


def _local_day(moment: str) -> str:
    """SQL that turns an ISO-8601 UTC moment into the business's local day."""
    return f"CAST(strptime(substr({moment}, 1, 19), '%Y-%m-%dT%H:%M:%S') + to_hours(CAST($offset AS BIGINT)) AS DATE)"


_PRODUCTS_SQL = """
WITH last_cost AS (
    SELECT m.product_id, arg_max(m.unit_cost_e6, m.rowid) AS unit_cost_e6
    FROM reg.stock_movement m
    WHERE m.tenant_id = $tenant AND m.unit_cost_e6 IS NOT NULL
    GROUP BY m.product_id
){created_cte}
SELECT
    p.tenant_id,
    p.id AS product_id,
    p.base_unit AS unit,
    coalesce(p.unit_cost_e6, lc.unit_cost_e6) AS unit_cost_e6,
    p.is_active = 1 AS is_active,
    p.is_sample = 1 AS is_sample,
    {created_day} AS created_day
FROM reg.product p
LEFT JOIN last_cost lc ON lc.product_id = p.id
{created_join}
WHERE p.tenant_id = $tenant
ORDER BY p.id
"""

# The register writes `product.create` to the audit log when a product is born in it (E1-42); imported products are
# born with their opening balance instead, so the first movement of the ledger covers them.
_CREATED_CTE = """, created AS (
    SELECT a.entity_id AS product_id, min(a.occurred_at) AS occurred_at
    FROM reg.audit_log a
    WHERE a.tenant_id = $tenant AND a.entity = 'product' AND a.action = 'product.create'
    GROUP BY a.entity_id
)"""


def _products_sql(*, has_audit: bool) -> str:
    """Build the catalog query, with the creation day from the audit log when the schema has one (migration 11)."""
    if has_audit:
        return _PRODUCTS_SQL.format(
            created_cte=_CREATED_CTE,
            created_day=_local_day("c.occurred_at"),
            created_join="LEFT JOIN created c ON c.product_id = p.id",
        )
    return _PRODUCTS_SQL.format(created_cte="", created_day="CAST(NULL AS DATE)", created_join="")


_MOVEMENTS_SQL = f"""
SELECT m.tenant_id, m.product_id, {_local_day("m.occurred_at")} AS day, CAST(sum(m.quantity_milli) AS BIGINT) AS quantity_milli
FROM reg.stock_movement m
WHERE m.tenant_id = $tenant
GROUP BY ALL
ORDER BY day, m.product_id
"""


def _register_tables(connection: duckdb.DuckDBPyConnection) -> set[str]:
    """List the tables of the attached register database."""
    rows = connection.execute("SELECT table_name FROM duckdb_tables() WHERE database_name = 'reg'").fetchall()
    return {row[0] for row in rows}


# The returned share of a line's subtotal, rounded half up in integers: subtotal x returned / sold.
_REVENUE_COLUMN = """,
    CAST(sum(sl.subtotal_cents - (2 * sl.subtotal_cents * coalesce(rt.quantity_milli, 0) + sl.quantity_milli)
             // (2 * sl.quantity_milli)) AS BIGINT) AS revenue_cents"""


def _demand_sql(*, has_moves: bool, revenue: str = "", by_sale: bool = False, with_promotion: bool = False) -> str:
    """Build the demand query, with the moves of sales between days when the schema has them (migration 39).

    With `by_sale` the rows are also kept apart per sale, for the analysis of tickets (ADR 0134); with
    `with_promotion` also per promotion rule, as the last column (ADR 0143).
    """
    sale_column = "\n    sl.sale_id," if by_sale else ""
    promotion = f",\n    sl.{PROMOTION_RULE_COLUMN}" if with_promotion else ""
    revenue = revenue + promotion
    sale_order = ", sl.sale_id" if by_sale else ""
    if has_moves:
        return _DEMAND_SQL.format(
            moment=_MOMENT_WITH_MOVES, moves_join="LEFT JOIN reg.sale_day_current dc ON dc.sale_id = s.id", revenue=revenue,
            sale_column=sale_column, sale_order=sale_order,
        )
    return _DEMAND_SQL.format(
        moment=_MOMENT_WITHOUT_MOVES, moves_join="", revenue=revenue, sale_column=sale_column, sale_order=sale_order
    )


def _sold_sql(*, has_moves: bool, by_sale: bool = False, with_promotion: bool = False) -> str:
    """Build the query of sold quantities with their revenue before VAT, per day or per sale and day."""
    return _demand_sql(has_moves=has_moves, revenue=_REVENUE_COLUMN, by_sale=by_sale, with_promotion=with_promotion)
