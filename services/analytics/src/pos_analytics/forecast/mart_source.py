"""Sales of one tenant read from the dbt marts in a DuckDB warehouse (F5-02, ADR 0119).

The marts hold every tenant, so this adapter filters by `tenant_id` in the query, like the others. They have no
inventory ledger yet: an analysis that needs one gets a `SourceError`, never an empty ledger that would look like
zero stock.
"""

from collections.abc import Mapping
from pathlib import Path
from typing import Final

import duckdb
import polars as pl

from .sources import DEMAND_SCHEMA, PRODUCT_SCHEMA, SOLD_SCHEMA, SourceError

DUCKDB_SCHEME: Final = "duckdb://"

_SOLD_SQL = """
SELECT tenant_id, product_id, unit, day, quantity_milli, revenue_cents
FROM fct_product_daily_sales
WHERE tenant_id = $tenant
ORDER BY day, product_id
"""

_PRODUCTS_SQL = """
SELECT tenant_id, product_id, unit, CAST(NULL AS BIGINT) AS unit_cost_e6, is_active, false AS is_sample, created_day
FROM dim_product
WHERE tenant_id = $tenant
ORDER BY product_id
"""


class DbtMartSource:
    """Reads the marts `fct_product_daily_sales` and `dim_product` that `dbt build` leaves in the warehouse."""

    kind = "dbt_marts"

    def __init__(self, path: Path) -> None:
        """Point at a warehouse.

        Args:
            path: The DuckDB file dbt writes (`DUCKDB_PATH`). It is opened read-only and never changed.
        """
        self._path = path

    def daily_demand(self, tenant_id: str) -> pl.DataFrame:
        """Read the demand of one tenant from the sales mart.

        Args:
            tenant_id: The business whose sales are read.

        Returns:
            One row per product, unit and local day, with the columns of `DEMAND_SCHEMA`.

        Raises:
            SourceError: When the warehouse is missing or has no marts.
        """
        return self.sold_lines(tenant_id).select(list(DEMAND_SCHEMA))

    def sold_lines(self, tenant_id: str) -> pl.DataFrame:
        """Read what one tenant sold per product and local day, with its revenue before VAT.

        Args:
            tenant_id: The business whose sales are read.

        Returns:
            One row per product, unit and day with the columns of `SOLD_SCHEMA`.

        Raises:
            SourceError: When the warehouse is missing or has no marts.
        """
        return self._frame(tenant_id, _SOLD_SQL, SOLD_SCHEMA)

    def products(self, tenant_id: str) -> pl.DataFrame:
        """Read the product dimension of one tenant. The marts carry no cost yet, so every cost is null.

        Args:
            tenant_id: The business whose products are read.

        Returns:
            One row per product with the columns of `PRODUCT_SCHEMA`.

        Raises:
            SourceError: When the warehouse is missing or has no marts.
        """
        return self._frame(tenant_id, _PRODUCTS_SQL, PRODUCT_SCHEMA)

    def stock_movements(self, tenant_id: str) -> pl.DataFrame:
        """Refuse: the marts have no inventory ledger yet.

        Args:
            tenant_id: The business whose ledger was asked for.

        Raises:
            SourceError: Always, so an analysis never reads an empty ledger as zero stock.
        """
        raise SourceError("the dbt marts have no inventory ledger yet; use the core or a register database")

    def basket_lines(self, tenant_id: str) -> pl.DataFrame:
        """Refuse: the marts add sales up per day, so they no longer know which products shared a ticket.

        Args:
            tenant_id: The business whose tickets were asked for.

        Raises:
            SourceError: Always, so the analysis of tickets never reads a day as if it were one ticket.
        """
        raise SourceError("the dbt marts have no ticket lines; use the core or a register database")

    def _frame(self, tenant_id: str, sql: str, schema: Mapping[str, pl.DataType | type[pl.DataType]]) -> pl.DataFrame:
        """Run one query of one tenant against the warehouse, read-only."""
        if not self._path.is_file():
            raise SourceError(f"the warehouse does not exist: {self._path.name}")
        try:
            with duckdb.connect(str(self._path), read_only=True) as connection:
                rows = connection.execute(sql, {"tenant": tenant_id}).fetchall()
        except duckdb.Error as error:
            raise SourceError("the warehouse has no dbt marts; run dbt build first") from error
        return pl.DataFrame(rows, schema=dict(schema), orient="row")
