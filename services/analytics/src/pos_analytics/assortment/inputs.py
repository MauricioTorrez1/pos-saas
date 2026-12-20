"""What the assortment analysis reads about one tenant, and the check that nothing of another tenant got in."""

from dataclasses import dataclass
from datetime import date
from typing import Protocol

import polars as pl

from pos_analytics.forecast.series import TenantMismatchError
from pos_analytics.forecast.sources import MOVEMENT_SCHEMA, PRODUCT_SCHEMA, SOLD_SCHEMA


class InventorySource(Protocol):
    """Anything that can give the catalog, the inventory ledger and the sales of one tenant."""

    kind: str

    def products(self, tenant_id: str) -> pl.DataFrame:
        """Read the catalog of one tenant, with the columns of `PRODUCT_SCHEMA`."""
        ...

    def stock_movements(self, tenant_id: str) -> pl.DataFrame:
        """Read the inventory ledger of one tenant per product and day, with the columns of `MOVEMENT_SCHEMA`."""
        ...

    def sold_lines(self, tenant_id: str) -> pl.DataFrame:
        """Read the net sales of one tenant per product and day, with the columns of `SOLD_SCHEMA`."""
        ...


class FrameInventorySource:
    """Catalog, ledger and sales already in memory, for tests; it filters by tenant like any other source."""

    kind = "frame"

    def __init__(self, products: pl.DataFrame, movements: pl.DataFrame, sold: pl.DataFrame) -> None:
        """Wrap the three frames.

        Args:
            products: Rows with the columns of `PRODUCT_SCHEMA`, of one or many tenants.
            movements: Rows with the columns of `MOVEMENT_SCHEMA`.
            sold: Rows with the columns of `SOLD_SCHEMA`.
        """
        self._products = products.select(list(PRODUCT_SCHEMA)).cast(PRODUCT_SCHEMA)
        self._movements = movements.select(list(MOVEMENT_SCHEMA)).cast(MOVEMENT_SCHEMA)
        self._sold = sold.select(list(SOLD_SCHEMA)).cast(SOLD_SCHEMA)

    def products(self, tenant_id: str) -> pl.DataFrame:
        """Keep the products of one tenant."""
        return self._products.filter(pl.col("tenant_id") == tenant_id)

    def stock_movements(self, tenant_id: str) -> pl.DataFrame:
        """Keep the movements of one tenant."""
        return self._movements.filter(pl.col("tenant_id") == tenant_id)

    def sold_lines(self, tenant_id: str) -> pl.DataFrame:
        """Keep the sales of one tenant."""
        return self._sold.filter(pl.col("tenant_id") == tenant_id)


@dataclass(frozen=True)
class TenantInventory:
    """Everything the analysis needs about one tenant, already checked to belong to it.

    Attributes:
        tenant_id: The business.
        products: Its catalog (`PRODUCT_SCHEMA`).
        movements: Its ledger per product and day (`MOVEMENT_SCHEMA`).
        sold: Its net sales per product and day (`SOLD_SCHEMA`).
    """

    tenant_id: str
    products: pl.DataFrame
    movements: pl.DataFrame
    sold: pl.DataFrame

    @property
    def history_start(self) -> date | None:
        """The first day the register knows anything of this tenant: its first movement or sale."""
        days = [frame["day"].min() for frame in (self.movements, self.sold) if not frame.is_empty()]
        return min(days) if days else None  # type: ignore[type-var]


def load_inventory(tenant_id: str, source: InventorySource) -> TenantInventory:
    """Read one tenant from a source and refuse any row of another tenant.

    Args:
        tenant_id: The business to analyze.
        source: Where its data lives.

    Returns:
        The catalog, ledger and sales of that tenant.

    Raises:
        TenantMismatchError: When the source returned a row of another tenant. This must never happen.
    """
    frames = (
        source.products(tenant_id).cast(PRODUCT_SCHEMA),
        source.stock_movements(tenant_id).cast(MOVEMENT_SCHEMA),
        source.sold_lines(tenant_id).cast(SOLD_SCHEMA),
    )
    for frame in frames:
        if frame.filter(pl.col("tenant_id") != tenant_id).height > 0:
            raise TenantMismatchError("rows of another tenant reached this analysis")
    return TenantInventory(tenant_id, *frames)
