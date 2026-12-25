"""Whether the combos suggested on a day kept selling together in the weeks after (F5-09, ADR 0143).

The suggestion is rebuilt exactly as `/combos` gave it on `suggested_on` (same window, thresholds and margin filter,
ADR 0134 and 0136): the report is deterministic, so nothing has to be stored to know what was suggested. The pairs
are then measured on the tickets of `[suggested_on, suggested_on + follow_days)`, with the same counts, and each one
gets a status:

- `held`: the realized lift still reaches the minimum lift;
- `weakened`: above chance (lift over 1) but below the minimum;
- `vanished`: bought together no more than by chance, or never;
- `too_few_tickets`: one of the products sold in fewer tickets than the minimum, so the window says nothing yet.

The attach rate is the larger of the two confidences, the same one the threshold uses.
"""

from dataclasses import dataclass
from datetime import date, timedelta
from typing import Any, Final

import polars as pl

from pos_analytics.baskets.report import BasketSource, ComboConfig, build_combo_report
from pos_analytics.baskets.rules import measure_pairs
from pos_analytics.forecast.series import TenantMismatchError
from pos_analytics.forecast.sources import BASKET_SCHEMA, PRODUCT_SCHEMA

HELD: Final = "held"
WEAKENED: Final = "weakened"
VANISHED: Final = "vanished"
TOO_FEW_TICKETS: Final = "too_few_tickets"
STATUSES: Final = (HELD, WEAKENED, VANISHED, TOO_FEW_TICKETS)
DEFAULT_FOLLOW_DAYS: Final = 28
MAX_FOLLOW_DAYS: Final = 365
_DECIMALS: Final = 4

OUTCOME_SCHEMA: Final = {
    "rank": pl.UInt32,
    "product_a": pl.String,
    "product_b": pl.String,
    "suggested_baskets_together": pl.Int64,
    "suggested_lift": pl.Float64,
    "suggested_attach_rate": pl.Float64,
    "baskets_together": pl.Int64,
    "baskets_a": pl.Int64,
    "baskets_b": pl.Int64,
    "realized_lift": pl.Float64,
    "realized_attach_rate": pl.Float64,
    "lift_ratio": pl.Float64,
    "status": pl.String,
}


@dataclass(frozen=True)
class ComboOutcomeReport:
    """The suggested pairs, what they expected and what happened.

    Attributes:
        pairs: One row per suggested pair, in the order they were suggested.
        summary: The suggestion day, the follow window and how many pairs held.
    """

    pairs: pl.DataFrame
    summary: dict[str, Any]


def measure_combo_outcomes(
    tenant_id: str,
    source: BasketSource,
    suggested_on: date,
    as_of: date,
    config: ComboConfig | None = None,
    follow_days: int = DEFAULT_FOLLOW_DAYS,
) -> ComboOutcomeReport:
    """Rebuild the combos of `suggested_on` and check their association on the tickets that came after.

    Args:
        tenant_id: The business; only its rows are read.
        source: Where its catalog and tickets live.
        suggested_on: The `as_of` the combos were asked with.
        as_of: The day of the measurement; tickets on or after it are not read.
        config: The thresholds the combos were asked with; the defaults of `/combos` when omitted.
        follow_days: Length of the window after the suggestion.

    Returns:
        The pairs and the summary; `window_complete` is false while the follow window has not ended.

    Raises:
        TenantMismatchError: When the source returned a row of another tenant.
        ValueError: When the follow window is out of range or starts on or after `as_of`, or there were no
            tickets to suggest from.
    """
    config = config or ComboConfig()
    if not 1 <= follow_days <= MAX_FOLLOW_DAYS:
        raise ValueError(f"follow_days must be between 1 and {MAX_FOLLOW_DAYS}")
    if suggested_on >= as_of:
        raise ValueError("the suggestion day must be before the measurement day")
    suggestion = build_combo_report(tenant_id, source, suggested_on, config)
    window_end = min(suggested_on + timedelta(days=follow_days), as_of)
    follow = _follow_lines(tenant_id, source, suggested_on, window_end)
    pairs = _compare(suggestion.combos, follow, config)
    counts = pairs["status"].value_counts() if not pairs.is_empty() else None
    by_status = {status: _count(counts, status) for status in STATUSES}
    judged = pairs.height - by_status[TOO_FEW_TICKETS]
    summary = {
        "tenant_id": tenant_id,
        "suggested_on": suggested_on.isoformat(),
        "suggestion_window": suggestion.summary["window"],
        "follow_window": {
            "start": suggested_on.isoformat(),
            "end": window_end.isoformat(),
            "days": (window_end - suggested_on).days,
        },
        "window_complete": suggested_on + timedelta(days=follow_days) <= as_of,
        "thresholds": suggestion.summary["thresholds"],
        "suggested_pairs": pairs.height,
        "follow_baskets": follow["sale_id"].n_unique(),
        "by_status": by_status,
        "held_share": round(by_status[HELD] / judged, _DECIMALS) if judged else None,
    }
    return ComboOutcomeReport(pairs, summary)


def _follow_lines(tenant_id: str, source: BasketSource, start: date, end: date) -> pl.DataFrame:
    """The ticket lines of sellable products in the follow window, as the combo report would count them."""
    products = source.products(tenant_id).cast(PRODUCT_SCHEMA)
    lines = source.basket_lines(tenant_id).cast(BASKET_SCHEMA)
    for frame in (products, lines):
        if frame.filter(pl.col("tenant_id") != tenant_id).height > 0:
            raise TenantMismatchError("rows of another tenant reached this measurement")
    sellable = products.filter(pl.col("is_active") & ~pl.col("is_sample")).select("product_id")
    return lines.filter((pl.col("day") >= start) & (pl.col("day") < end)).join(sellable, on="product_id")


def _compare(suggested: pl.DataFrame, follow: pl.DataFrame, config: ComboConfig) -> pl.DataFrame:
    """Put the suggested and the realized measures of each pair side by side and give it a status."""
    expected = suggested.select(
        "product_a",
        "product_b",
        suggested_lift=pl.col("lift"),
        suggested_attach_rate=pl.max_horizontal("confidence_a_to_b", "confidence_b_to_a"),
        suggested_baskets_together=pl.col("baskets_together"),
    ).with_row_index("rank", offset=1)
    if expected.is_empty():
        return pl.DataFrame(schema=OUTCOME_SCHEMA)
    realized = measure_pairs(follow, expected.select("product_a", "product_b"))
    minimum = config.rules.min_baskets_together
    return (
        expected.join(realized, on=["product_a", "product_b"], how="left")
        .with_columns(
            realized_lift=pl.col("lift"),
            realized_attach_rate=pl.max_horizontal("confidence_a_to_b", "confidence_b_to_a"),
        )
        .with_columns(
            lift_ratio=(pl.col("realized_lift") / pl.col("suggested_lift")).round(_DECIMALS),
            status=pl.when(pl.min_horizontal("baskets_a", "baskets_b") < minimum)
            .then(pl.lit(TOO_FEW_TICKETS))
            .when(pl.col("realized_lift") >= config.rules.min_lift)
            .then(pl.lit(HELD))
            .when(pl.col("realized_lift") > 1.0)
            .then(pl.lit(WEAKENED))
            .otherwise(pl.lit(VANISHED)),
        )
        .sort("rank")
        .select(list(OUTCOME_SCHEMA))
        .cast(OUTCOME_SCHEMA)
    )


def _count(counts: pl.DataFrame | None, status: str) -> int:
    """How many pairs ended with one status."""
    if counts is None:
        return 0
    match = counts.filter(pl.col("status") == status)
    return int(match["count"][0]) if match.height else 0
