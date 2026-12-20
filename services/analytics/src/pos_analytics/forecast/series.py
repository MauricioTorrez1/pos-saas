"""Weekly demand series of one tenant, built from its daily demand."""

from dataclasses import dataclass
from datetime import date, timedelta

import numpy as np
import polars as pl

from .sources import DEMAND_SCHEMA


class TenantMismatchError(Exception):
    """Rows of another tenant reached the training of a tenant. This must never happen; training stops."""


@dataclass(frozen=True)
class ProductKey:
    """A product in the unit it was sold in.

    Attributes:
        product_id: Id of the product in the register.
        unit: `piece`, `meter`, `kilogram` or `liter`.
    """

    product_id: str
    unit: str


@dataclass(frozen=True)
class WeeklySeries:
    """The complete weeks of demand of one tenant, one row per product.

    Attributes:
        tenant_id: The business the series belong to.
        first_week: Monday of the first week.
        products: One key per row of `quantities`.
        quantities: Matrix of products by weeks, in thousandths of each product's unit.
    """

    tenant_id: str
    first_week: date
    products: tuple[ProductKey, ...]
    quantities: np.ndarray

    @property
    def weeks(self) -> int:
        """Number of complete weeks in the series."""
        return int(self.quantities.shape[1])

    @property
    def end_week(self) -> date:
        """Monday of the first week after the series, where a forecast starts."""
        return self.week_start(self.weeks)

    def week_start(self, index: int) -> date:
        """Monday of a week of the series, or of a week after it.

        Args:
            index: Position of the week, 0 for the first one.

        Returns:
            The Monday that starts that week.
        """
        return self.first_week + timedelta(weeks=index)


def monday_of(day: date) -> date:
    """Return the Monday of the week of a day.

    Args:
        day: Any day.

    Returns:
        The Monday on or before it.
    """
    return day - timedelta(days=day.weekday())


def build_weekly_series(demand: pl.DataFrame, tenant_id: str, as_of: date | None = None) -> WeeklySeries:
    """Add up the daily demand of one tenant into complete weeks, Monday to Sunday.

    The week that holds `as_of` is not complete yet and is left out. Weeks without sales of a product are zeros, which
    is what most hardware products look like.

    Args:
        demand: Daily demand with the columns of `DEMAND_SCHEMA`, of this tenant only.
        tenant_id: The business being trained.
        as_of: The day the training happens. By default the day after the last sale.

    Returns:
        The weekly series, possibly with zero weeks when there is no complete week yet.

    Raises:
        TenantMismatchError: When any row belongs to another tenant.
        ValueError: When there is no demand at all.
    """
    demand = demand.select(list(DEMAND_SCHEMA)).cast(DEMAND_SCHEMA)
    if demand.is_empty():
        raise ValueError("the tenant has no sales to learn from")
    if demand.filter(pl.col("tenant_id") != tenant_id).height > 0:
        raise TenantMismatchError("rows of another tenant reached this training")

    last_day: date = demand["day"].max()  # type: ignore[assignment]
    end_week = monday_of(as_of or last_day + timedelta(days=1))
    first_week = monday_of(demand["day"].min())  # type: ignore[arg-type]
    weekly = (
        demand.filter(pl.col("day") < end_week)
        .with_columns(week=pl.col("day").dt.truncate("1w"))
        .group_by("product_id", "unit", "week")
        .agg(pl.col("quantity_milli").sum())
        .sort("product_id", "unit", "week")
    )
    weeks = max(0, (end_week - first_week).days // 7)
    keys = weekly.select("product_id", "unit").unique(maintain_order=True)
    products = tuple(ProductKey(row[0], row[1]) for row in keys.iter_rows())
    index = {key: position for position, key in enumerate(products)}
    quantities = np.zeros((len(products), weeks), dtype=np.float64)
    for product_id, unit, week, quantity in weekly.iter_rows():
        quantities[index[ProductKey(product_id, unit)], (week - first_week).days // 7] = quantity
    return WeeklySeries(tenant_id, first_week, products, quantities)
