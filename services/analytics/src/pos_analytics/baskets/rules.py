"""Association rules between pairs of products bought in the same ticket (F5-04, ADR 0134).

A basket is one completed sale with the products it kept after returns. For every pair of products the analysis
counts the baskets that hold both and derives the three classic measures:

- support: the share of all baskets that hold both;
- confidence A→B: of the baskets with A, the share that also holds B;
- lift: how many times more often the pair appears than if A and B were bought independently.

Counts are integers; only these ratios are decimals. Nothing is random, so the same tickets always give the same
rules, ordered the same way.
"""

from dataclasses import dataclass
from typing import Final

import polars as pl

MAX_DAYS: Final = 730


@dataclass(frozen=True)
class RuleConfig:
    """Thresholds that keep only pairs worth proposing as a combo.

    Attributes:
        days: Length of the window of tickets, in days.
        min_baskets_together: Fewest tickets that must hold both products; it is the main guard against noise.
        min_confidence: Fewest share of the tickets of either product that must also hold the other.
        min_lift: Fewest times above chance the pair must appear; 1 means no association at all.
    """

    days: int = 180
    min_baskets_together: int = 5
    min_confidence: float = 0.1
    min_lift: float = 1.2

    def __post_init__(self) -> None:
        """Refuse thresholds that make no sense."""
        if not 1 <= self.days <= MAX_DAYS:
            raise ValueError(f"days must be between 1 and {MAX_DAYS}")
        if self.min_baskets_together < 2:
            raise ValueError("min_baskets_together must be at least 2, or one ticket would be a pattern")
        if not 0.0 <= self.min_confidence <= 1.0:
            raise ValueError("min_confidence must be between 0 and 1")
        if self.min_lift < 1.0:
            raise ValueError("min_lift must be at least 1, or the pair would sell together less than by chance")


@dataclass(frozen=True)
class PairRules:
    """The pairs that passed the thresholds, and the counts behind them.

    Attributes:
        pairs: One row per unordered pair (`product_a` < `product_b`) with its counts and measures.
        baskets: Tickets in the window.
        multi_product_baskets: Tickets with two products or more, the only ones that can show a pair.
        pairs_counted: Pairs seen together at least once among the products frequent enough to qualify.
    """

    pairs: pl.DataFrame
    baskets: int
    multi_product_baskets: int
    pairs_counted: int


PAIR_SCHEMA: Final = {
    "product_a": pl.String,
    "product_b": pl.String,
    "baskets_together": pl.Int64,
    "baskets_a": pl.Int64,
    "baskets_b": pl.Int64,
    "support": pl.Float64,
    "confidence_a_to_b": pl.Float64,
    "confidence_b_to_a": pl.Float64,
    "lift": pl.Float64,
}

_DECIMALS: Final = 4


def mine_pair_rules(lines: pl.DataFrame, config: RuleConfig) -> PairRules:
    """Find the pairs of products bought together more than chance would explain.

    A product that appears in fewer tickets than `min_baskets_together` cannot be part of a qualifying pair, so it is
    dropped before pairing (the Apriori property); this keeps the self-join small.

    Args:
        lines: Ticket lines of one tenant in the window, with at least `sale_id` and `product_id`.
        config: The thresholds.

    Returns:
        The qualifying pairs, strongest lift first, and the counts of the window.
    """
    items = lines.select("sale_id", "product_id").unique()
    baskets = items["sale_id"].n_unique()
    basket_sizes = items.group_by("sale_id").agg(size=pl.len())
    multi_product_baskets = basket_sizes.filter(pl.col("size") >= 2).height
    product_counts = items.group_by("product_id").agg(baskets=pl.len().cast(pl.Int64))
    frequent = product_counts.filter(pl.col("baskets") >= config.min_baskets_together)
    candidates = items.join(frequent.select("product_id"), on="product_id")
    together = (
        candidates.join(candidates, on="sale_id", suffix="_b")
        .filter(pl.col("product_id") < pl.col("product_id_b"))
        .group_by("product_id", "product_id_b")
        .agg(baskets_together=pl.len().cast(pl.Int64))
        .rename({"product_id": "product_a", "product_id_b": "product_b"})
    )
    measured = _measure(together, product_counts, baskets)
    passing = measured.filter(
        (pl.col("baskets_together") >= config.min_baskets_together)
        & (pl.col("lift") >= config.min_lift)
        & (pl.max_horizontal("confidence_a_to_b", "confidence_b_to_a") >= config.min_confidence)
    )
    ordered = passing.sort(
        ["lift", "baskets_together", "product_a", "product_b"], descending=[True, True, False, False]
    ).select(list(PAIR_SCHEMA))
    return PairRules(ordered.cast(PAIR_SCHEMA), baskets, multi_product_baskets, together.height)


def measure_pairs(lines: pl.DataFrame, pairs: pl.DataFrame) -> pl.DataFrame:
    """Measure given pairs on some tickets with the same counts and ratios as `mine_pair_rules`, without thresholds.

    Used to check, on the tickets after a suggestion, whether its association held (F5-09, ADR 0143).

    Args:
        lines: Ticket lines of one tenant, with at least `sale_id` and `product_id`.
        pairs: The pairs to measure, with `product_a` < `product_b`.

    Returns:
        One row per pair with the columns of `PAIR_SCHEMA`; a pair never seen together has zero counts and lift.
    """
    items = lines.select("sale_id", "product_id").unique()
    baskets = items["sale_id"].n_unique()
    product_counts = items.group_by("product_id").agg(baskets=pl.len().cast(pl.Int64))
    wanted = pairs.select("product_a", "product_b").unique()
    in_pairs = pl.concat([wanted["product_a"], wanted["product_b"]]).unique()
    candidates = items.filter(pl.col("product_id").is_in(in_pairs.implode()))
    together = (
        candidates.join(candidates, on="sale_id", suffix="_b")
        .filter(pl.col("product_id") < pl.col("product_id_b"))
        .group_by("product_id", "product_id_b")
        .agg(baskets_together=pl.len().cast(pl.Int64))
        .rename({"product_id": "product_a", "product_id_b": "product_b"})
    )
    counted = wanted.join(together, on=["product_a", "product_b"], how="left").with_columns(
        pl.col("baskets_together").fill_null(0)
    )
    zero_counts = pl.DataFrame({"product_id": in_pairs}).join(product_counts, on="product_id", how="left").fill_null(0)
    measured = _measure(counted, zero_counts, baskets).with_columns(
        [pl.col(name).fill_nan(0.0).fill_null(0.0) for name in ("confidence_a_to_b", "confidence_b_to_a", "lift")]
    )
    return measured.select(list(PAIR_SCHEMA)).cast(PAIR_SCHEMA)


def _measure(together: pl.DataFrame, product_counts: pl.DataFrame, baskets: int) -> pl.DataFrame:
    """Add the counts of each product and the support, confidences and lift of every pair."""
    counts_a = product_counts.rename({"product_id": "product_a", "baskets": "baskets_a"})
    counts_b = product_counts.rename({"product_id": "product_b", "baskets": "baskets_b"})
    both = pl.col("baskets_together").cast(pl.Float64)
    total = float(baskets) if baskets else 1.0
    return (
        together.join(counts_a, on="product_a")
        .join(counts_b, on="product_b")
        .with_columns(
            support=(both / total).round(_DECIMALS),
            confidence_a_to_b=(both / pl.col("baskets_a")).round(_DECIMALS),
            confidence_b_to_a=(both / pl.col("baskets_b")).round(_DECIMALS),
            lift=(both * total / (pl.col("baskets_a") * pl.col("baskets_b")).cast(pl.Float64)).round(_DECIMALS),
        )
    )
