"""Slow movers: products with stock on hand and no sale for a long time, ranked by the money tied up (F5-03, ADR 0116).

Each row carries a reason code and the figures behind it, so a later explanation (F5-07) only phrases them and never
has to invent a number.
"""

from dataclasses import dataclass
from datetime import date
from typing import Final

import polars as pl

from .inputs import InventorySource, TenantInventory, load_inventory
from .ledger import stock_on, value_cents

DEFAULT_WINDOWS: Final = (60, 90, 180)


@dataclass(frozen=True)
class SlowMoverConfig:
    """Which idle periods count.

    Attributes:
        windows: Days without a sale that make a product slow; each product is reported in the longest one it meets.
    """

    windows: tuple[int, ...] = DEFAULT_WINDOWS

    def __post_init__(self) -> None:
        """Refuse empty or non-positive windows and keep them sorted."""
        if not self.windows or any(days < 1 for days in self.windows):
            raise ValueError("every window needs at least one day")
        object.__setattr__(self, "windows", tuple(sorted(set(self.windows))))


@dataclass(frozen=True)
class SlowMoverReport:
    """The slow movers of one tenant.

    Attributes:
        summary: Day of the run, history, counts and money per window, and how many products were left out and why.
        products: One row per slow mover, the most money tied up first.
    """

    summary: dict[str, object]
    products: pl.DataFrame


def idle_products(inventory: TenantInventory, as_of: date) -> pl.DataFrame:
    """Gather, for every product with stock, when it was first known and when it last sold.

    A product is first known on the earliest of its creation in the register, its first movement and its first sale.
    Samples never count.

    Args:
        inventory: The tenant's data.
        as_of: The day of the run; nothing of this day or later counts.

    Returns:
        One row per product with stock above zero, with `days_known` and `idle_days` (days since its last sale, or since
        it was first known when it never sold).
    """
    sold = inventory.sold.filter(pl.col("day") < as_of)
    last_sale = sold.group_by("product_id").agg(last_sale_day=pl.col("day").max(), first_sale_day=pl.col("day").min())
    first_movement = (
        inventory.movements.filter(pl.col("day") < as_of).group_by("product_id").agg(first_movement_day=pl.col("day").min())
    )
    frame = (
        inventory.products.filter(~pl.col("is_sample"))
        .join(stock_on(inventory.movements, as_of), on="product_id", how="inner")
        .filter(pl.col("stock_milli") > 0)
        .join(last_sale, on="product_id", how="left")
        .join(first_movement, on="product_id", how="left")
        .with_columns(
            first_seen_day=pl.min_horizontal("created_day", "first_movement_day", "first_sale_day"),
        )
    )
    as_of_literal = pl.lit(as_of)
    return frame.with_columns(
        days_known=(as_of_literal - pl.col("first_seen_day")).dt.total_days(),
        days_since_last_sale=(as_of_literal - pl.col("last_sale_day")).dt.total_days(),
    ).with_columns(idle_days=pl.coalesce("days_since_last_sale", "days_known"))


def find_slow_movers(inventory: TenantInventory, as_of: date, config: SlowMoverConfig) -> SlowMoverReport:
    """Find the products that hold stock and did not sell in the configured windows.

    A product enters the longest window it meets, provided the register has known it at least that long. A product
    that never sold but is known for less than the shortest window is left out as `too_new`, because its silence proves
    nothing yet. Discontinued products that would be slow are left out as `discontinued`. A product without cost is reported with a null amount and the `missing_cost` flag.

    Args:
        inventory: The tenant's data.
        as_of: The day of the run.
        config: The windows.

    Returns:
        The summary and the ranked rows.
    """
    shortest = config.windows[0]
    window = pl.lit(None, dtype=pl.Int64)
    for days in config.windows:
        meets = (pl.col("idle_days") >= days) & (pl.col("days_known") >= days)
        window = pl.when(meets).then(pl.lit(days)).otherwise(window)
    with_stock = idle_products(inventory, as_of).with_columns(window_days=window)
    discontinued = with_stock.filter(~pl.col("is_active") & (pl.col("idle_days") >= shortest))
    active = with_stock.filter(pl.col("is_active"))
    too_new = active.filter(pl.col("last_sale_day").is_null() & (pl.col("days_known") < shortest))
    slow = active.filter(pl.col("window_days").is_not_null()).with_columns(
        reason_code=pl.when(pl.col("last_sale_day").is_null()).then(pl.lit("never_sold")).otherwise(pl.lit("no_sale_in_window")),
        tied_up_cents=value_cents(pl.col("stock_milli"), pl.col("unit_cost_e6")),
        flags=pl.concat_list(pl.when(pl.col("unit_cost_e6").is_null()).then(pl.lit("missing_cost"))).list.drop_nulls(),
    )
    ranked = slow.sort(
        ["tied_up_cents", "stock_milli", "product_id"], descending=[True, True, False], nulls_last=True
    ).select(
        "product_id",
        "unit",
        "reason_code",
        "window_days",
        "stock_milli",
        "unit_cost_e6",
        "tied_up_cents",
        "last_sale_day",
        "days_since_last_sale",
        "first_seen_day",
        "days_known",
        "flags",
    )
    history_start = inventory.history_start
    summary = {
        "tenant_id": inventory.tenant_id,
        "as_of": as_of.isoformat(),
        "history_start": history_start.isoformat() if history_start else None,
        "history_days": (as_of - history_start).days if history_start else 0,
        "windows": {
            str(days): _window_totals(ranked.filter(pl.col("window_days") == days)) for days in config.windows
        },
        "slow_movers": ranked.height,
        "tied_up_cents": int(ranked["tied_up_cents"].sum() or 0),
        "without_cost": ranked.filter(pl.col("unit_cost_e6").is_null()).height,
        "excluded": {"too_new": too_new.height, "discontinued": discontinued.height},
    }
    return SlowMoverReport(summary, ranked)


def build_slow_mover_report(
    tenant_id: str, source: InventorySource, as_of: date, config: SlowMoverConfig | None = None
) -> SlowMoverReport:
    """Read one tenant and find its slow movers.

    Args:
        tenant_id: The business; only its rows are read.
        source: Where its catalog, ledger and sales live.
        as_of: The day of the run.
        config: The windows; 60, 90 and 180 days when omitted.

    Returns:
        The summary and the ranked rows.

    Raises:
        TenantMismatchError: When the source returned rows of another tenant.
    """
    return find_slow_movers(load_inventory(tenant_id, source), as_of, config or SlowMoverConfig())


def _window_totals(rows: pl.DataFrame) -> dict[str, int]:
    """Count the slow movers of one window and the money they tie up."""
    return {"products": rows.height, "tied_up_cents": int(rows["tied_up_cents"].sum() or 0)}
