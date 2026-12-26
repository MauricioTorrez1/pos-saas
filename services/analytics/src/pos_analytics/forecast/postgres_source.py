"""Sales, catalog and inventory ledger of one tenant, read from the core's PostgreSQL (F5-01, ADR 0119).

It returns the same frames as `RegisterSqliteSource`, mapped from the tables the registers sync to the core. Every
query runs in a READ ONLY transaction that pins `app.tenant_id` exactly like the core does, so row-level security
shows one business and nothing else; the queries also filter by tenant themselves, as a second fence.

Since V34 (ADR 0121) the core keeps the cost the owner typed in the register and the first stock of a product as an
`opening_balance` entry, so the cost is the typed one, else the one of the last stock entry with a cost, else null,
exactly as the register reads it. What the core still does not have degrades as ADR 0119 says: `is_sample` is
always false. Since V44 (ADR 0144) it keeps the rules of each line in `sale_line_promotion`, which V46 grants to
the read-only role (ADR 0147), so the promotions are measured from the core too (ADR 0143).
"""

import os
import uuid
from collections.abc import Mapping
from typing import Final
from urllib.parse import urlsplit

import polars as pl
import psycopg

from .sources import (
    BASKET_SCHEMA,
    DEMAND_SCHEMA,
    MEXICO_CITY_UTC_OFFSET_HOURS,
    MOVEMENT_SCHEMA,
    PRODUCT_SCHEMA,
    PROMOTION_LINE_SCHEMA,
    PROMOTION_RULE_COLUMN,
    PROMOTION_TABLE,
    SOLD_SCHEMA,
    PromotionDataUnavailable,
    SourceError,
)

# What a core before V44 (no table) or V46 (no grant) answers: the promotions are not there yet, not an outage.
_PROMOTIONS_NOT_READABLE: Final = (psycopg.errors.UndefinedTable, psycopg.errors.InsufficientPrivilege)

PASSWORD_VARIABLE: Final = "ANALYTICS_DB_PASSWORD"
POSTGRES_SCHEMES: Final = ("postgres", "postgresql")


def _local_day(moment: str) -> str:
    """SQL that turns a `timestamptz` into the business's local day, with the same fixed offset as the register."""
    return f"(({moment} AT TIME ZONE 'UTC') + make_interval(hours => %(offset)s::integer))::date"


# A sale counts on the to_date of its latest move (E1-74), else on the business day it was captured for (E1-60),
# else on the local day it was charged: the same day as the register's reports. A sale given back whole is a
# cancelled sale (ADRs 0061 and 0100); partial returns are subtracted from their lines.
_DEMAND_SQL = f"""
WITH refunded AS (
    SELECT r.sale_id, sum(r.total_cents) AS total_cents
    FROM sale_return r
    WHERE r.tenant_id = %(tenant)s
    GROUP BY r.sale_id
), returned AS (
    SELECT rl.sale_line_id, sum(rl.quantity_milli) AS quantity_milli
    FROM sale_return_line rl
    WHERE rl.tenant_id = %(tenant)s
    GROUP BY rl.sale_line_id
), latest_move AS (
    SELECT DISTINCT ON (m.sale_id) m.sale_id, m.to_date
    FROM sale_day_move m
    WHERE m.tenant_id = %(tenant)s
    ORDER BY m.sale_id, m.occurred_at DESC, m.id DESC
), counted_sale AS (
    SELECT s.id, coalesce(lm.to_date, s.business_date, {_local_day("s.completed_at")}) AS day
    FROM sale s
    LEFT JOIN refunded f ON f.sale_id = s.id
    LEFT JOIN latest_move lm ON lm.sale_id = s.id
    WHERE s.tenant_id = %(tenant)s
      AND coalesce(f.total_cents, 0) < s.total_cents
)
SELECT
    sl.tenant_id::text AS tenant_id,{{sale_column}}
    sl.product_id::text AS product_id,
    sl.unit,
    cs.day,
    sum(sl.quantity_milli - coalesce(rt.quantity_milli, 0))::bigint AS quantity_milli{{revenue}}
FROM sale_line sl
JOIN counted_sale cs ON cs.id = sl.sale_id
LEFT JOIN returned rt ON rt.sale_line_id = sl.id{{promotion_join}}
WHERE sl.tenant_id = %(tenant)s
GROUP BY sl.tenant_id, sl.product_id, sl.unit, cs.day{{sale_order}}{{promotion_group}}
HAVING sum(sl.quantity_milli - coalesce(rt.quantity_milli, 0)) > 0
ORDER BY cs.day, sl.product_id{{sale_order}}
"""

# The returned share of a line's subtotal, rounded half up in integers: subtotal x returned / sold. numeric keeps
# the product from overflowing, and div() is the integer division the register's query does.
_REVENUE_COLUMN = """,
    sum(sl.subtotal_cents
        - div(2 * sl.subtotal_cents::numeric * coalesce(rt.quantity_milli, 0) + sl.quantity_milli,
              2 * sl.quantity_milli))::bigint AS revenue_cents"""

def _demand_sql(*, revenue: str = "", by_sale: bool = False, with_promotion: bool = False) -> str:
    """Build the demand query, with the revenue before VAT when asked and kept apart per sale with `by_sale`.

    With `with_promotion` the rows are also kept apart per the first rule that priced each line, as the last column
    (ADR 0143), exactly as `RegisterSqliteSource.promotion_lines` reads the register.
    """
    promotion = f",\n    slp.rule_id::text AS {PROMOTION_RULE_COLUMN}" if with_promotion else ""
    return _DEMAND_SQL.format(
        revenue=revenue + promotion,
        sale_column="\n    sl.sale_id::text AS sale_id," if by_sale else "",
        sale_order=", sl.sale_id" if by_sale else "",
        promotion_join=(
            f"\nLEFT JOIN {PROMOTION_TABLE} slp"
            " ON slp.tenant_id = sl.tenant_id AND slp.sale_line_id = sl.id AND slp.position = 1"
            if with_promotion
            else ""
        ),
        promotion_group=", slp.rule_id" if with_promotion else "",
    )


# The cost the owner typed (ADR 0121), else the last stock entry with a cost, else null: never zero.
_PRODUCTS_SQL = f"""
WITH last_cost AS (
    SELECT DISTINCT ON (r.product_id) r.product_id, r.unit_cost_e6
    FROM stock_receipt r
    WHERE r.tenant_id = %(tenant)s AND r.unit_cost_e6 IS NOT NULL
    ORDER BY r.product_id, r.occurred_at DESC, r.received_at DESC, r.id DESC
)
SELECT
    p.tenant_id::text AS tenant_id,
    p.id::text AS product_id,
    p.unit,
    coalesce(p.unit_cost_e6, lc.unit_cost_e6) AS unit_cost_e6,
    p.status = 'active' AND p.deleted_at IS NULL AS is_active,
    false AS is_sample,
    {_local_day("p.created_at")} AS created_day
FROM product p
LEFT JOIN last_cost lc ON lc.product_id = p.id
WHERE p.tenant_id = %(tenant)s
ORDER BY p.id
"""

# The core keeps no movement rows for sales and returns yet (E1-25): like its own valuation, the ledger is the stock
# entries, minus the sale lines at the moment they were charged, plus the returned lines at the moment of their
# operation, plus the adjustments and write-offs.
_MOVEMENTS_SQL = f"""
WITH ledger AS (
    SELECT r.tenant_id, r.product_id, r.occurred_at AS moment, r.quantity_milli
    FROM stock_receipt r
    WHERE r.tenant_id = %(tenant)s
    UNION ALL
    SELECT l.tenant_id, l.product_id, s.completed_at, -l.quantity_milli
    FROM sale_line l
    JOIN sale s ON s.tenant_id = l.tenant_id AND s.id = l.sale_id
    WHERE l.tenant_id = %(tenant)s
    UNION ALL
    SELECT rl.tenant_id, l.product_id, coalesce(o.occurred_at, h.received_at), rl.quantity_milli
    FROM sale_return_line rl
    JOIN sale_line l ON l.tenant_id = rl.tenant_id AND l.id = rl.sale_line_id
    JOIN sale_return h ON h.tenant_id = rl.tenant_id AND h.id = rl.return_id
    LEFT JOIN sync_operation o ON o.tenant_id = h.tenant_id AND o.op_id = h.op_id
    WHERE rl.tenant_id = %(tenant)s
    UNION ALL
    SELECT m.tenant_id, m.product_id, m.occurred_at, m.quantity_milli
    FROM stock_movement m
    WHERE m.tenant_id = %(tenant)s
)
SELECT tenant_id::text AS tenant_id, product_id::text AS product_id, {_local_day("moment")} AS day,
       sum(quantity_milli)::bigint AS quantity_milli
FROM ledger
GROUP BY tenant_id, product_id, day
ORDER BY day, product_id
"""


class PostgresSalesSource:
    """Reads one tenant at a time from the core's PostgreSQL with the read-only role `pos_analytics`."""

    kind = "core_postgres"

    def __init__(
        self,
        conninfo: str,
        utc_offset_hours: int = MEXICO_CITY_UTC_OFFSET_HOURS,
        connect_timeout_seconds: int = 10,
    ) -> None:
        """Point at the core's database.

        Args:
            conninfo: A libpq connection string or URL, with the password already in it when one is needed.
            utc_offset_hours: Offset of the business's local time, which decides the day of a sale.
            connect_timeout_seconds: How long to wait for the server before giving up.
        """
        self._conninfo = conninfo
        self._utc_offset_hours = utc_offset_hours
        self._connect_timeout_seconds = connect_timeout_seconds

    @classmethod
    def from_url(cls, url: str, environ: Mapping[str, str] | None = None) -> "PostgresSalesSource":
        """Build a source from a `postgres://user@host:port/db` URL and the password in `ANALYTICS_DB_PASSWORD`.

        A password inside the URL is refused: it would end up in the shell history and the process list.

        Args:
            url: The URL, without a password.
            environ: Where to read the password from; the process environment when omitted.

        Returns:
            The source.

        Raises:
            SourceError: When the URL is not a PostgreSQL URL or carries a password.
        """
        return cls(conninfo_from_url(url, environ))

    def daily_demand(self, tenant_id: str) -> pl.DataFrame:
        """Read the demand of one tenant, as `RegisterSqliteSource.daily_demand` does.

        Args:
            tenant_id: The business whose sales are read.

        Returns:
            One row per product, unit and local day, with the columns of `DEMAND_SCHEMA`.

        Raises:
            SourceError: When the database cannot be read or the tenant is not a UUID.
        """
        return self._frame(tenant_id, _demand_sql(), DEMAND_SCHEMA)

    def sold_lines(self, tenant_id: str) -> pl.DataFrame:
        """Read what one tenant sold per product and local day, with its revenue before VAT.

        Args:
            tenant_id: The business whose sales are read.

        Returns:
            One row per product, unit and day with the columns of `SOLD_SCHEMA`.

        Raises:
            SourceError: When the database cannot be read or the tenant is not a UUID.
        """
        return self._frame(tenant_id, _demand_sql(revenue=_REVENUE_COLUMN), SOLD_SCHEMA)

    def basket_lines(self, tenant_id: str) -> pl.DataFrame:
        """Read what one tenant sold per ticket and product, as `RegisterSqliteSource.basket_lines` does (ADR 0134).

        Args:
            tenant_id: The business whose tickets are read.

        Returns:
            One row per sale and product with the columns of `BASKET_SCHEMA`.

        Raises:
            SourceError: When the database cannot be read or the tenant is not a UUID.
        """
        return self._frame(tenant_id, _demand_sql(revenue=_REVENUE_COLUMN, by_sale=True), BASKET_SCHEMA)

    def promotion_lines(self, tenant_id: str) -> pl.DataFrame:
        """Read the net ticket lines of one tenant with the first rule that priced each line (ADR 0143).

        The same lines as `basket_lines`, kept apart per rule as `RegisterSqliteSource.promotion_lines` does; a line no
        promotion touched has a null rule.

        Args:
            tenant_id: The business whose tickets are read.

        Returns:
            One row per sale, product and rule with the columns of `PROMOTION_LINE_SCHEMA`.

        Raises:
            SourceError: When the database cannot be read or the tenant is not a UUID.
            PromotionDataUnavailable: When the core predates V44, or V46 has not granted the table to the role yet.
        """
        sql = _demand_sql(revenue=_REVENUE_COLUMN, by_sale=True, with_promotion=True)
        try:
            return self._frame(tenant_id, sql, PROMOTION_LINE_SCHEMA)
        except SourceError as error:
            if isinstance(error.__cause__, _PROMOTIONS_NOT_READABLE):
                raise PromotionDataUnavailable("the core does not let analytics read the sales' promotions yet") from error
            raise

    def products(self, tenant_id: str) -> pl.DataFrame:
        """Read the catalog of one tenant with the best cost the core knows.

        Args:
            tenant_id: The business whose products are read.

        Returns:
            One row per product with the columns of `PRODUCT_SCHEMA`; a product without a stock entry has a null cost.

        Raises:
            SourceError: When the database cannot be read or the tenant is not a UUID.
        """
        return self._frame(tenant_id, _PRODUCTS_SQL, PRODUCT_SCHEMA)

    def stock_movements(self, tenant_id: str) -> pl.DataFrame:
        """Read the inventory ledger of one tenant, added up per product and local day.

        Args:
            tenant_id: The business whose ledger is read.

        Returns:
            One row per product and day with the columns of `MOVEMENT_SCHEMA`; the stock is their running sum.

        Raises:
            SourceError: When the database cannot be read or the tenant is not a UUID.
        """
        return self._frame(tenant_id, _MOVEMENTS_SQL, MOVEMENT_SCHEMA)

    def _frame(self, tenant_id: str, sql: str, schema: Mapping[str, pl.DataType | type[pl.DataType]]) -> pl.DataFrame:
        """Run one query of one tenant and shape its rows."""
        rows = self._fetch(tenant_uuid(tenant_id), sql)
        return pl.DataFrame(rows, schema=dict(schema), orient="row")

    def _fetch(self, tenant: uuid.UUID, sql: str) -> list[tuple[object, ...]]:
        """Run one query inside a READ ONLY transaction pinned to one tenant, as the core pins its own."""
        try:
            with psycopg.connect(self._conninfo, connect_timeout=self._connect_timeout_seconds) as connection:
                connection.read_only = True
                with connection.transaction():
                    connection.execute("SELECT set_config('app.tenant_id', %s, true)", [str(tenant)])
                    return connection.execute(sql, {"tenant": tenant, "offset": self._utc_offset_hours}).fetchall()
        except psycopg.Error as error:
            # The driver's message names the host and the role, never the password.
            first_line = str(error).strip().splitlines()[0] if str(error).strip() else type(error).__name__
            raise SourceError(f"the core database could not be read: {first_line}") from error


def conninfo_from_url(url: str, environ: Mapping[str, str] | None = None) -> str:
    """Turn a `postgres://user@host:port/db` URL and the password in `ANALYTICS_DB_PASSWORD` into a connection string.

    A password inside the URL is refused: it would end up in the shell history and the process list.

    Args:
        url: The URL, without a password.
        environ: Where to read the password from; the process environment when omitted.

    Returns:
        The libpq connection string, with the password when one is set.

    Raises:
        SourceError: When the URL is not a PostgreSQL URL or carries a password.
    """
    parts = urlsplit(url)
    if parts.scheme not in POSTGRES_SCHEMES:
        raise SourceError("the source is not a postgres:// URL")
    if parts.password is not None:
        raise SourceError(f"never put the password in the URL; set {PASSWORD_VARIABLE} instead")
    password = (environ if environ is not None else os.environ).get(PASSWORD_VARIABLE, "")
    return psycopg.conninfo.make_conninfo(url, password=password) if password else url


def tenant_uuid(tenant_id: str) -> uuid.UUID:
    """Parse a tenant id, because the core keys every business by a UUID.

    Args:
        tenant_id: The id as text.

    Returns:
        The UUID.

    Raises:
        SourceError: When it is not a UUID.
    """
    try:
        return uuid.UUID(tenant_id)
    except ValueError as error:
        raise SourceError("the tenant id is not a UUID") from error
