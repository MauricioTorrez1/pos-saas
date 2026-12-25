"""The effect of each promotion rule on the sales and margin of its products (F5-09, ADR 0143).

A rule's run is the days it priced sale lines (`sale_line_promotion`, F3-14; a line with several rules counts for the
first one). Its products are those sold
under it. Their sales during the run, on every line (promoted or not), are set against the same number of days just
before the run (the pre-period). The rest of the store over the same two periods is the comparable baseline: when
the whole business sold 10 % more, a promoted product that sold 10 % more gained nothing, so

    adjusted uplift = (1 + revenue uplift of the products) / (1 + revenue change of the rest) - 1

The margin is revenue before VAT minus the cost the register would use today (`PRODUCT_SCHEMA`); one product with
an unknown cost makes the rule's margin unknown, never zero.

Until the register records the rule of each line, the source raises `PromotionDataUnavailable` and the report says
so instead of guessing.
"""

from dataclasses import dataclass
from datetime import date, timedelta
from typing import Any, Final

import polars as pl

from pos_analytics.assortment.ledger import value_cents
from pos_analytics.forecast.series import TenantMismatchError
from pos_analytics.forecast.sources import (
    PRODUCT_SCHEMA,
    PROMOTION_LINE_SCHEMA,
    PROMOTION_RULE_COLUMN,
    PROMOTION_TABLE,
    PromotionDataUnavailable,
)

MEASURED: Final = "measured"
RUNNING: Final = "running"
NO_BASELINE: Final = "no_baseline"
NO_PROMOTION_DATA: Final = "no_promotion_data"
NO_PROMOTIONS: Final = "no_promotions"
OK: Final = "ok"
NO_DATA_MESSAGE: Final = (
    "Las ventas todavía no dicen qué promoción se aplicó en cada renglón: hace falta la caja con promociones en el "
    "cobro (F3-14). No se midió nada."
)
_DECIMALS: Final = 4

PRODUCT_COLUMNS: Final = {
    "rule_id": pl.String,
    "product_id": pl.String,
    "unit": pl.String,
    "pre_quantity_milli": pl.Int64,
    "promo_quantity_milli": pl.Int64,
    "quantity_uplift": pl.Float64,
    "pre_revenue_cents": pl.Int64,
    "promo_revenue_cents": pl.Int64,
    "pre_margin_cents": pl.Int64,
    "promo_margin_cents": pl.Int64,
}


@dataclass(frozen=True)
class PromotionOutcomeReport:
    """What each promotion did.

    Attributes:
        rules: One row per rule, latest run first.
        products: One row per rule and product.
        summary: The status of the measurement (`ok`, `no_promotions` or `no_promotion_data`) and its message.
    """

    rules: list[dict[str, Any]]
    products: pl.DataFrame
    summary: dict[str, Any]


def measure_promotions(tenant_id: str, source: object, as_of: date) -> PromotionOutcomeReport:
    """Measure every promotion rule of one tenant that ran before `as_of`.

    Args:
        tenant_id: The business; only its rows are read.
        source: Where its catalog and tickets live; a source without `promotion_lines` has no promotion data.
        as_of: The day of the measurement; tickets on or after it are not read.

    Returns:
        The rules, their products and the summary. Without promotion data the report is empty and says why.

    Raises:
        TenantMismatchError: When the source returned a row of another tenant.
    """
    reader = getattr(source, "promotion_lines", None)
    if reader is None:
        return _without_data(tenant_id, as_of)
    try:
        lines = reader(tenant_id)
    except PromotionDataUnavailable:
        return _without_data(tenant_id, as_of)
    lines = lines.select(list(PROMOTION_LINE_SCHEMA)).cast(PROMOTION_LINE_SCHEMA).filter(pl.col("day") < as_of)
    products = source.products(tenant_id).cast(PRODUCT_SCHEMA)  # type: ignore[attr-defined]
    for frame in (lines, products):
        if frame.filter(pl.col("tenant_id") != tenant_id).height > 0:
            raise TenantMismatchError("rows of another tenant reached this measurement")
    costed = lines.join(products.select("product_id", "unit_cost_e6"), on="product_id", how="left").with_columns(
        margin_cents=pl.col("revenue_cents") - value_cents(pl.col("quantity_milli"), pl.col("unit_cost_e6"))
    )
    rule_ids = costed.filter(pl.col(PROMOTION_RULE_COLUMN).is_not_null())[PROMOTION_RULE_COLUMN].unique().sort()
    rules: list[dict[str, Any]] = []
    product_frames = []
    for rule_id in rule_ids:
        rule, rule_products = _measure_rule(rule_id, costed, as_of)
        rules.append(rule)
        product_frames.append(rule_products)
    rules.sort(key=lambda row: (row["end"], row["rule_id"]), reverse=True)
    summary = {
        "tenant_id": tenant_id,
        "as_of": as_of.isoformat(),
        "status": OK if rules else NO_PROMOTIONS,
        "message": None if rules else "Ninguna venta antes de esta fecha se cobró con una promoción.",
        "rules": len(rules),
    }
    frame = pl.concat(product_frames) if product_frames else pl.DataFrame(schema=PRODUCT_COLUMNS)
    return PromotionOutcomeReport(rules, frame, summary)


def _without_data(tenant_id: str, as_of: date) -> PromotionOutcomeReport:
    """The report of a source that does not record promotion rules yet: empty, and saying so."""
    summary = {
        "tenant_id": tenant_id,
        "as_of": as_of.isoformat(),
        "status": NO_PROMOTION_DATA,
        "message": NO_DATA_MESSAGE,
        "expected_table": PROMOTION_TABLE,
        "rules": 0,
    }
    return PromotionOutcomeReport([], pl.DataFrame(schema=PRODUCT_COLUMNS), summary)


def _measure_rule(rule_id: str, lines: pl.DataFrame, as_of: date) -> tuple[dict[str, Any], pl.DataFrame]:
    """Compare one rule's run with the days before it, for its products and for the rest of the store."""
    promoted = lines.filter(pl.col(PROMOTION_RULE_COLUMN) == rule_id)
    start: date = promoted["day"].min()  # type: ignore[assignment]
    end: date = promoted["day"].max() + timedelta(days=1)  # type: ignore[operator]
    days = (end - start).days
    pre_start = start - timedelta(days=days)
    keys = promoted.select("product_id", "unit").unique()
    treated = lines.join(keys, on=["product_id", "unit"])
    rest = lines.join(keys, on=["product_id", "unit"], how="anti")
    during, before = _between(treated, start, end), _between(treated, pre_start, start)
    product_rows = _product_rows(rule_id, keys, before, during)
    pre_revenue, promo_revenue = _sum(before, "revenue_cents"), _sum(during, "revenue_cents")
    rest_pre, rest_promo = _sum(_between(rest, pre_start, start), "revenue_cents"), _sum(_between(rest, start, end), "revenue_cents")
    uplift = _change(promo_revenue, pre_revenue)
    control = _change(rest_promo, rest_pre)
    adjusted = None if uplift is None or control is None or control <= -1 else (1 + uplift) / (1 + control) - 1
    pre_margin, promo_margin = _margin(before), _margin(during)
    # The pre-period needs the products' own history: a product first sold during it has no full baseline.
    no_baseline = pre_start < treated["day"].min() or pre_revenue == 0  # type: ignore[operator]
    rule = {
        "rule_id": rule_id,
        "status": NO_BASELINE if no_baseline else RUNNING if end >= as_of else MEASURED,
        "start": start.isoformat(),
        "end": end.isoformat(),
        "days": days,
        "pre_period": {"start": pre_start.isoformat(), "end": start.isoformat()},
        "products": keys.height,
        "promoted_lines": promoted.height,
        "promoted_sales": promoted["sale_id"].n_unique(),
        "promoted_share_of_quantity": _share(_sum(promoted, "quantity_milli"), _sum(during, "quantity_milli")),
        "pre_revenue_cents": pre_revenue,
        "promo_revenue_cents": promo_revenue,
        "revenue_uplift": _rounded(uplift),
        "control_revenue_change": _rounded(control),
        "adjusted_revenue_uplift": _rounded(adjusted),
        "pre_margin_cents": pre_margin,
        "promo_margin_cents": promo_margin,
        "margin_change_cents": None if pre_margin is None or promo_margin is None else promo_margin - pre_margin,
    }
    return rule, product_rows


def _between(lines: pl.DataFrame, start: date, end: date) -> pl.DataFrame:
    """The lines of the days `[start, end)`."""
    return lines.filter((pl.col("day") >= start) & (pl.col("day") < end))


def _product_rows(rule_id: str, keys: pl.DataFrame, before: pl.DataFrame, during: pl.DataFrame) -> pl.DataFrame:
    """Quantity, revenue and margin of each product of the rule before and during its run."""

    def totals(frame: pl.DataFrame, prefix: str) -> pl.DataFrame:
        return frame.group_by("product_id", "unit").agg(
            pl.col("quantity_milli").sum().alias(f"{prefix}_quantity_milli"),
            pl.col("revenue_cents").sum().alias(f"{prefix}_revenue_cents"),
            pl.when(pl.col("margin_cents").is_null().any())
            .then(pl.lit(None, pl.Int64))
            .otherwise(pl.col("margin_cents").sum())
            .alias(f"{prefix}_margin_cents"),
        )

    joined = (
        keys.join(totals(before, "pre"), on=["product_id", "unit"], how="left")
        .join(totals(during, "promo"), on=["product_id", "unit"], how="left")
        .with_columns(
            pl.col(name).fill_null(0)
            for name in ("pre_quantity_milli", "promo_quantity_milli", "pre_revenue_cents", "promo_revenue_cents")
        )
        .with_columns(
            rule_id=pl.lit(rule_id),
            quantity_uplift=pl.when(pl.col("pre_quantity_milli") > 0)
            .then((pl.col("promo_quantity_milli") / pl.col("pre_quantity_milli") - 1).round(_DECIMALS))
            .otherwise(None),
        )
    )
    return joined.select(list(PRODUCT_COLUMNS)).cast(PRODUCT_COLUMNS).sort("product_id", "unit")


def _sum(frame: pl.DataFrame, column: str) -> int:
    """Add up an integer column, zero for no rows."""
    return int(frame[column].sum() or 0)


def _margin(frame: pl.DataFrame) -> int | None:
    """Margin of some lines in cents, unknown when any of their products has no cost."""
    if frame["margin_cents"].null_count() > 0:
        return None
    return _sum(frame, "margin_cents")


def _change(after: int, before: int) -> float | None:
    """Relative change from one period to the next, unknown when the first sold nothing."""
    return after / before - 1 if before else None


def _share(part: int, whole: int) -> float | None:
    """A share rounded for the report."""
    return round(part / whole, _DECIMALS) if whole else None


def _rounded(value: float | None) -> float | None:
    """Round a ratio for the report."""
    return None if value is None else round(value, _DECIMALS)
