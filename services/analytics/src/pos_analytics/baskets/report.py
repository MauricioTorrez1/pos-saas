"""Combos of one tenant: the pairs bought together, priced from their tickets and passed through the margin filter.

A combo is one sale unit of each product. Its price is what the business actually charged for those units in the
window, before VAT; its cost is the cost the register would use today (`PRODUCT_SCHEMA`). Python only proposes: the
owner decides any discount when approving the suggestion (F5-08), within the room this report gives (ADR 0134).
"""

from dataclasses import dataclass
from datetime import date, timedelta
from typing import Final, Protocol

import polars as pl

from pos_analytics.assortment.ledger import value_cents
from pos_analytics.forecast.series import TenantMismatchError
from pos_analytics.forecast.sources import BASKET_SCHEMA, PRODUCT_SCHEMA

from .margin import MarginStatus, check_margin, validate_min_margin
from .rules import RuleConfig, mine_pair_rules

DEFAULT_MIN_MARGIN_BP: Final = 1_500
_UNIT_MILLI: Final = 1_000


class BasketSource(Protocol):
    """Anything that can give the catalog and the ticket lines of one tenant."""

    kind: str

    def products(self, tenant_id: str) -> pl.DataFrame:
        """Read the catalog of one tenant, with the columns of `PRODUCT_SCHEMA`."""
        ...

    def basket_lines(self, tenant_id: str) -> pl.DataFrame:
        """Read the net lines of every ticket of one tenant, with the columns of `BASKET_SCHEMA`."""
        ...


@dataclass(frozen=True)
class ComboConfig:
    """What the owner asks of the combos.

    Attributes:
        rules: Window and thresholds of the association rules.
        min_margin_bp: The owner's minimum margin in basis points; no combo below it is proposed.
        include_unknown_cost: Also list, flagged, the combos with a product whose cost is unknown.
    """

    rules: RuleConfig = RuleConfig()
    min_margin_bp: int = DEFAULT_MIN_MARGIN_BP
    include_unknown_cost: bool = False

    def __post_init__(self) -> None:
        """Refuse a minimum margin out of range."""
        validate_min_margin(self.min_margin_bp)


@dataclass(frozen=True)
class ComboReport:
    """The combos and what was counted to find them.

    Attributes:
        combos: One row per proposed pair.
        summary: Window, counts of tickets and pairs, and how many were left out by the margin filter and why.
    """

    combos: pl.DataFrame
    summary: dict[str, object]


def build_combo_report(tenant_id: str, source: BasketSource, as_of: date, config: ComboConfig) -> ComboReport:
    """Propose combos of one tenant from its tickets of the window before `as_of`.

    Args:
        tenant_id: The business; only its rows are read.
        source: Where its catalog and tickets live.
        as_of: First day after the window.
        config: Thresholds and the minimum margin.

    Returns:
        The combos, strongest association first, and the summary.

    Raises:
        TenantMismatchError: When the source returned a row of another tenant.
        ValueError: When the business has no ticket in the window.
    """
    products, lines = _load(tenant_id, source)
    start = as_of - timedelta(days=config.rules.days)
    window = lines.filter((pl.col("day") >= start) & (pl.col("day") < as_of))
    if window.is_empty():
        raise ValueError("no tickets in the window")
    sellable = products.filter(pl.col("is_active") & ~pl.col("is_sample")).select("product_id", "unit_cost_e6")
    rules = mine_pair_rules(window.join(sellable.select("product_id"), on="product_id"), config.rules)
    priced = _with_unit_prices(rules.pairs, window, sellable)
    checked = _with_margin(priced, config.min_margin_bp)
    statuses = checked["margin_status"].value_counts() if not checked.is_empty() else None
    shown = [MarginStatus.OK.value] + ([MarginStatus.UNKNOWN_COST.value] if config.include_unknown_cost else [])
    combos = checked.filter(pl.col("margin_status").is_in(shown))
    summary: dict[str, object] = {
        "tenant_id": tenant_id,
        "window": {"start": start.isoformat(), "end": as_of.isoformat(), "days": config.rules.days},
        "thresholds": {
            "min_baskets_together": config.rules.min_baskets_together,
            "min_confidence": config.rules.min_confidence,
            "min_lift": config.rules.min_lift,
            "min_margin_bp": config.min_margin_bp,
        },
        "baskets": rules.baskets,
        "multi_product_baskets": rules.multi_product_baskets,
        "pairs_counted": rules.pairs_counted,
        "associated_pairs": rules.pairs.height,
        "combos": combos.height,
        "left_out": {
            "below_minimum": _count(statuses, MarginStatus.BELOW_MINIMUM),
            "unknown_cost": 0 if config.include_unknown_cost else _count(statuses, MarginStatus.UNKNOWN_COST),
        },
        "flagged_unknown_cost": _count(statuses, MarginStatus.UNKNOWN_COST) if config.include_unknown_cost else 0,
    }
    return ComboReport(combos, summary)


def _load(tenant_id: str, source: BasketSource) -> tuple[pl.DataFrame, pl.DataFrame]:
    """Read the catalog and the tickets of one tenant and refuse any row of another."""
    products = source.products(tenant_id).cast(PRODUCT_SCHEMA)
    lines = source.basket_lines(tenant_id).cast(BASKET_SCHEMA)
    for frame in (products, lines):
        if frame.filter(pl.col("tenant_id") != tenant_id).height > 0:
            raise TenantMismatchError("rows of another tenant reached this analysis")
    return products, lines


def _with_unit_prices(pairs: pl.DataFrame, window: pl.DataFrame, sellable: pl.DataFrame) -> pl.DataFrame:
    """Add to each pair the price and cost of one unit of each product, in cents, and their sum.

    The price of a unit is the revenue before VAT over the quantity sold in the window, rounded half up. A null cost
    stays null, and so does the cost of a combo with any part of it unknown.
    """
    per_product = (
        window.group_by("product_id")
        .agg(revenue_cents=pl.col("revenue_cents").sum(), quantity_milli=pl.col("quantity_milli").sum())
        .join(sellable, on="product_id")
        .select(
            "product_id",
            price_cents=(
                (pl.col("revenue_cents").cast(pl.Int128) * 2 * _UNIT_MILLI + pl.col("quantity_milli"))
                // (2 * pl.col("quantity_milli").cast(pl.Int128))
            ).cast(pl.Int64),
            cost_cents=value_cents(pl.lit(_UNIT_MILLI, dtype=pl.Int64), pl.col("unit_cost_e6")),
        )
    )
    side_a = per_product.rename({"product_id": "product_a", "price_cents": "price_a_cents", "cost_cents": "cost_a_cents"})
    side_b = per_product.rename({"product_id": "product_b", "price_cents": "price_b_cents", "cost_cents": "cost_b_cents"})
    return (
        pairs.join(side_a, on="product_a", how="left", maintain_order="left")
        .join(side_b, on="product_b", how="left", maintain_order="left")
        .with_columns(
            combo_price_cents=pl.col("price_a_cents") + pl.col("price_b_cents"),
            combo_cost_cents=pl.col("cost_a_cents") + pl.col("cost_b_cents"),
        )
    )


def _with_margin(priced: pl.DataFrame, min_margin_bp: int) -> pl.DataFrame:
    """Run every combo through the minimum-margin filter and add its status and room for a discount."""
    checks = [
        check_margin(row["combo_price_cents"], row["combo_cost_cents"], min_margin_bp)
        for row in priced.select("combo_price_cents", "combo_cost_cents").iter_rows(named=True)
    ]
    return priced.with_columns(
        pl.Series("margin_status", [check.status.value for check in checks], dtype=pl.String),
        pl.Series("margin_bp", [check.margin_bp for check in checks], dtype=pl.Int64),
        pl.Series("min_price_cents", [check.min_price_cents for check in checks], dtype=pl.Int64),
        pl.Series("max_discount_cents", [check.max_discount_cents for check in checks], dtype=pl.Int64),
        pl.Series("max_discount_bp", [check.max_discount_bp for check in checks], dtype=pl.Int64),
    )


def _count(statuses: pl.DataFrame | None, status: MarginStatus) -> int:
    """How many combos got one status."""
    if statuses is None:
        return 0
    match = statuses.filter(pl.col("margin_status") == status.value)
    return int(match["count"][0]) if match.height else 0
