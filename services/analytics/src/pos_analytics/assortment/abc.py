"""ABC by contribution, XYZ by demand variability, and inventory turnover of one tenant (F5-11, ADR 0116).

Money stays in integer cents and costs in millionths of a peso; only shares, coefficients of variation and turnover
are decimals. A product without a cost is flagged and left out of everything that needs one, never valued at zero.
"""

from dataclasses import dataclass, field
from datetime import date, timedelta
from typing import Final, Literal

import polars as pl

from .inputs import InventorySource, TenantInventory, load_inventory
from .ledger import average_value_cents, int128, stock_day_sums, stock_on, value_cents

type AbcMetric = Literal["gross_profit", "revenue"]

BASIS_POINTS: Final = 10_000
_METRIC_COLUMNS: Final[dict[str, str]] = {"gross_profit": "gross_profit_cents", "revenue": "revenue_cents"}


@dataclass(frozen=True)
class AbcConfig:
    """How products are classified.

    Attributes:
        metric: `gross_profit` (revenue before VAT minus cost of goods sold) or `revenue`.
        days: Length of the window that ends the day before `as_of`; it starts no earlier than the tenant's history.
        a_share_bp: Cumulative share of the metric that class A covers, in basis points (8000 = 80 %).
        b_share_bp: Cumulative share covered by A and B together (9500 = A plus the next 15 %).
        x_max_cv: Highest coefficient of variation of weekly sales for class X.
        y_max_cv: Highest one for class Y; above it is Z.
        min_weeks: Complete weeks needed before XYZ is computed at all.
    """

    metric: AbcMetric = "gross_profit"
    days: int = 90
    a_share_bp: int = 8000
    b_share_bp: int = 9500
    x_max_cv: float = 0.5
    y_max_cv: float = 1.0
    min_weeks: int = 4

    def __post_init__(self) -> None:
        """Refuse thresholds that cannot make three ordered classes."""
        if self.metric not in _METRIC_COLUMNS:
            raise ValueError(f"unknown metric: {self.metric}")
        if self.days < 1:
            raise ValueError("the window needs at least one day")
        if not 0 < self.a_share_bp < self.b_share_bp <= BASIS_POINTS:
            raise ValueError("the shares must satisfy 0 < A < A+B <= 100 %")
        if not 0 < self.x_max_cv < self.y_max_cv:
            raise ValueError("the variability limits must satisfy 0 < X < Y")
        if self.min_weeks < 2:
            raise ValueError("XYZ needs at least two weeks")


@dataclass(frozen=True)
class AbcReport:
    """The classification of one tenant.

    Attributes:
        summary: Window, counts per class, coverage of costs and turnover of the whole store.
        products: One row per product with its numbers, classes and flags.
    """

    summary: dict[str, object]
    products: pl.DataFrame = field(repr=False)


def classify_abc(frame: pl.DataFrame, metric_column: str, a_share_bp: int, b_share_bp: int) -> pl.DataFrame:
    """Give each product its ABC class by its share of the metric, Pareto style.

    Products are ranked from the highest metric down. A product is A while the share accumulated *before* it is under
    `a_share_bp`, so the product that crosses the line is still A; B likewise up to `b_share_bp`; the rest is C. Products
    tied on the metric share the best class any of them reached, so a tie is never split. A metric of zero or less is C.
    A null metric (no cost for gross profit) gets no class.

    Args:
        frame: One row per product, with `product_id` and the metric in integer cents.
        metric_column: The column to rank by.
        a_share_bp: Share of class A in basis points.
        b_share_bp: Share of A and B together in basis points.

    Returns:
        The frame with `abc_class` (A, B, C or null) and `metric_share_pct` (share of the positive total, a decimal).
    """
    metric = pl.col(metric_column)
    positive = pl.when(metric > 0).then(metric).otherwise(0).cast(pl.Int64)
    ranked = frame.with_columns(_positive=positive).sort(
        [metric_column, "product_id"], descending=[True, False], nulls_last=True
    )
    total = int(ranked["_positive"].sum() or 0)
    before = pl.col("_positive").cum_sum() - pl.col("_positive")
    raw_class = (
        pl.when(metric.is_null())
        .then(None)
        .when((metric <= 0) | (total == 0))
        .then(pl.lit("C"))
        .when(before.cast(pl.Int128) * int128(BASIS_POINTS) < int128(a_share_bp) * int128(total))
        .then(pl.lit("A"))
        .when(before.cast(pl.Int128) * int128(BASIS_POINTS) < int128(b_share_bp) * int128(total))
        .then(pl.lit("B"))
        .otherwise(pl.lit("C"))
    )
    share = (pl.col("_positive") * 100 / total) if total > 0 else pl.lit(0.0)
    return (
        ranked.with_columns(_raw=raw_class, metric_share_pct=share.round(4))
        .with_columns(abc_class=pl.col("_raw").min().over(metric_column))
        .drop("_positive", "_raw")
    )


def classify_xyz(sold: pl.DataFrame, start: date, end: date, config: AbcConfig) -> tuple[pl.DataFrame, int]:
    """Give each product its XYZ class by the coefficient of variation of its weekly sales.

    Only complete Monday-to-Sunday weeks inside `[start, end)` count, weeks without sales included as zero. The
    coefficient is the population standard deviation over the mean.

    Args:
        sold: Net sales per product and day (`SOLD_SCHEMA`).
        start: First day of the window.
        end: First day after the window.
        config: The variability limits and the weeks required.

    Returns:
        `product_id`, `weekly_cv` and `xyz_class` for every product that sold in those weeks, and the number of weeks.
        With fewer weeks than `config.min_weeks` the frame is empty.
    """
    first_week = start + timedelta(days=(7 - start.weekday()) % 7)
    end_week = end - timedelta(days=end.weekday())
    weeks = max(0, (end_week - first_week).days // 7)
    empty = pl.DataFrame(schema={"product_id": pl.String, "weekly_cv": pl.Float64, "xyz_class": pl.String})
    if weeks < config.min_weeks:
        return empty, weeks
    weekly = (
        sold.filter((pl.col("day") >= first_week) & (pl.col("day") < end_week))
        .with_columns(week=pl.col("day").dt.truncate("1w"))
        .group_by("product_id", "week")
        .agg(quantity=pl.col("quantity_milli").sum().cast(pl.Float64))
    )
    stats = weekly.group_by("product_id").agg(
        total=pl.col("quantity").sum(), squares=(pl.col("quantity") ** 2).sum()
    )
    mean = pl.col("total") / weeks
    variance = (pl.col("squares") / weeks - mean**2).clip(lower_bound=0.0)
    cv = variance.sqrt() / mean
    xyz = (
        pl.when(pl.col("weekly_cv") <= config.x_max_cv)
        .then(pl.lit("X"))
        .when(pl.col("weekly_cv") <= config.y_max_cv)
        .then(pl.lit("Y"))
        .otherwise(pl.lit("Z"))
    )
    result = stats.filter(pl.col("total") > 0).with_columns(weekly_cv=cv.round(4)).with_columns(xyz_class=xyz)
    return result.select("product_id", "weekly_cv", "xyz_class"), weeks


def analysis_window(inventory: TenantInventory, as_of: date, days: int) -> tuple[date, date]:
    """Choose the days to analyze: the `days` before `as_of`, but never before the tenant's history starts.

    Days before the register knew the store would count as zero stock and zero sales, which is not true.

    Args:
        inventory: The tenant's data.
        as_of: The day of the run; it is not part of the window.
        days: The wanted length.

    Returns:
        The first day and the first day after the window.

    Raises:
        ValueError: When the tenant has no history before `as_of`.
    """
    start = as_of - timedelta(days=days)
    history_start = inventory.history_start
    if history_start is None or history_start >= as_of:
        raise ValueError("the tenant has no history before the day of the run")
    return max(start, history_start), as_of


def product_numbers(inventory: TenantInventory, start: date, end: date) -> pl.DataFrame:
    """Gather per product what it sold, what that cost, and what stock it held in the window.

    The products are those that sold in the window plus the active ones with stock at its end; samples never count.

    Args:
        inventory: The tenant's data.
        start: First day of the window.
        end: First day after the window.

    Returns:
        One row per product with sales, cost of goods sold, gross profit, stock, average inventory value and flags.
    """
    days = (end - start).days
    sold = (
        inventory.sold.filter((pl.col("day") >= start) & (pl.col("day") < end))
        .group_by("product_id")
        .agg(sold_milli=pl.col("quantity_milli").sum(), revenue_cents=pl.col("revenue_cents").sum())
    )
    catalog = inventory.products.select("product_id", "unit", "unit_cost_e6", "is_active", "is_sample")
    frame = (
        catalog.join(sold, on="product_id", how="full", coalesce=True)
        .join(stock_on(inventory.movements, end), on="product_id", how="left")
        .join(stock_day_sums(inventory.movements, start, end), on="product_id", how="left")
        .with_columns(
            pl.col("sold_milli", "revenue_cents", "stock_milli", "stock_day_sum_milli").fill_null(0),
            pl.col("is_active").fill_null(False),
            pl.col("is_sample").fill_null(False),
        )
        .filter(~pl.col("is_sample") & ((pl.col("sold_milli") > 0) | (pl.col("is_active") & (pl.col("stock_milli") > 0))))
    )
    cogs = value_cents(pl.col("sold_milli"), pl.col("unit_cost_e6"))
    return frame.with_columns(
        cogs_cents=cogs,
        gross_profit_cents=pl.col("revenue_cents") - cogs,
        stock_value_cents=value_cents(pl.col("stock_milli").clip(lower_bound=0), pl.col("unit_cost_e6")),
        average_inventory_cents=average_value_cents(pl.col("stock_day_sum_milli"), pl.col("unit_cost_e6"), days),
    ).with_columns(
        flags=pl.concat_list(
            pl.when(pl.col("unit_cost_e6").is_null()).then(pl.lit("missing_cost")),
            pl.when(pl.col("sold_milli") == 0).then(pl.lit("no_sales")),
            pl.when(pl.col("stock_milli") < 0).then(pl.lit("negative_stock")),
            pl.when(~pl.col("is_active")).then(pl.lit("discontinued")),
        ).list.drop_nulls()
    )


def with_turnover(frame: pl.DataFrame, days: int) -> pl.DataFrame:
    """Add inventory turnover and days of inventory per product.

    Turnover is the cost of goods sold over the average inventory value. Without average inventory it is null, never
    infinite; without cost of goods sold the days of inventory are null.

    Args:
        frame: Rows from `product_numbers`.
        days: Length of the window.

    Returns:
        The frame with `turnover` and `days_of_inventory`, decimals.
    """
    average = pl.col("average_inventory_cents")
    cogs = pl.col("cogs_cents")
    return frame.with_columns(
        turnover=pl.when(average > 0).then((cogs / average).round(4)),
        days_of_inventory=pl.when((average > 0) & (cogs > 0)).then((average * days / cogs).round(1)),
    )


def build_abc_report(
    tenant_id: str, source: InventorySource, as_of: date, config: AbcConfig | None = None
) -> AbcReport:
    """Classify the products of one tenant and measure how fast its inventory turns.

    Args:
        tenant_id: The business; only its rows are read.
        source: Where its catalog, ledger and sales live.
        as_of: The day of the run; the window ends the day before.
        config: Metric and thresholds; the defaults of `AbcConfig` when omitted.

    Returns:
        The summary and the rows per product, ranked by the metric.

    Raises:
        TenantMismatchError: When the source returned rows of another tenant.
        ValueError: When the tenant has no history before `as_of`.
    """
    config = config or AbcConfig()
    inventory = load_inventory(tenant_id, source)
    start, end = analysis_window(inventory, as_of, config.days)
    days = (end - start).days
    numbers = with_turnover(product_numbers(inventory, start, end), days)
    metric_column = _METRIC_COLUMNS[config.metric]
    classified = classify_abc(numbers, metric_column, config.a_share_bp, config.b_share_bp)
    xyz, weeks = classify_xyz(inventory.sold, start, end, config)
    products = classified.join(xyz, on="product_id", how="left")
    summary = {
        "tenant_id": tenant_id,
        "as_of": as_of.isoformat(),
        "window": {"start": start.isoformat(), "end": (end - timedelta(days=1)).isoformat(), "days": days},
        "history_start": inventory.history_start.isoformat() if inventory.history_start else None,
        "metric": config.metric,
        "thresholds": {
            "a_share_pct": config.a_share_bp / 100,
            "b_share_pct": (config.b_share_bp - config.a_share_bp) / 100,
            "x_max_cv": config.x_max_cv,
            "y_max_cv": config.y_max_cv,
        },
        "products": products.height,
        "abc": _class_counts(products, "abc_class", metric_column),
        "xyz": {"weeks": weeks, "insufficient_history": weeks < config.min_weeks, **_counts(products, "xyz_class")},
        "cost_coverage": _cost_coverage(products),
        "turnover": _store_turnover(products, days),
    }
    return AbcReport(summary, _ordered(products))


def _class_counts(products: pl.DataFrame, column: str, metric_column: str) -> dict[str, object]:
    """Count products and add up the metric per class; products with no class are `unclassified`."""
    result: dict[str, object] = {}
    for label in ("A", "B", "C"):
        rows = products.filter(pl.col(column) == label)
        result[label] = {"products": rows.height, "metric_cents": int(rows[metric_column].sum() or 0)}
    result["unclassified"] = products.filter(pl.col(column).is_null()).height
    return result


def _counts(products: pl.DataFrame, column: str) -> dict[str, int]:
    """Count products per class of a column, with `unclassified` for nulls."""
    counts = {label: products.filter(pl.col(column) == label).height for label in ("X", "Y", "Z")}
    return {**counts, "unclassified": products.filter(pl.col(column).is_null()).height}


def _cost_coverage(products: pl.DataFrame) -> dict[str, object]:
    """Say how much of the revenue comes from products whose cost is unknown."""
    without_cost = products.filter(pl.col("unit_cost_e6").is_null())
    revenue = int(products["revenue_cents"].sum() or 0)
    revenue_without_cost = int(without_cost["revenue_cents"].sum() or 0)
    return {
        "products_without_cost": without_cost.height,
        "revenue_cents": revenue,
        "revenue_without_cost_cents": revenue_without_cost,
        "revenue_without_cost_pct": round(revenue_without_cost * 100 / revenue, 2) if revenue else 0.0,
    }


def _store_turnover(products: pl.DataFrame, days: int) -> dict[str, object]:
    """Turnover of the whole store over the products with a cost."""
    costed = products.filter(pl.col("unit_cost_e6").is_not_null())
    cogs = int(costed["cogs_cents"].sum() or 0)
    average = int(costed["average_inventory_cents"].sum() or 0)
    return {
        "cogs_cents": cogs,
        "average_inventory_cents": average,
        "turnover": round(cogs / average, 4) if average > 0 else None,
        "days_of_inventory": round(average * days / cogs, 1) if average > 0 and cogs > 0 else None,
    }


def _ordered(products: pl.DataFrame) -> pl.DataFrame:
    """Choose and order the columns a reader sees."""
    return products.select(
        "product_id",
        "unit",
        "abc_class",
        "xyz_class",
        "metric_share_pct",
        "revenue_cents",
        "cogs_cents",
        "gross_profit_cents",
        "sold_milli",
        "stock_milli",
        "unit_cost_e6",
        "stock_value_cents",
        "average_inventory_cents",
        "turnover",
        "days_of_inventory",
        "weekly_cv",
        "flags",
    )
