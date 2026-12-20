"""Stock and money from the inventory ledger, in integers only (ADR 0011).

Stock is never stored: it is the running sum of the immutable ledger. A value in cents is a quantity in thousandths
times a unit cost in millionths of a peso, so it divides by 10^7; products of both are done in 128-bit integers.
"""

from datetime import date
from typing import Final

import polars as pl

_CENTS_DIVISOR: Final = 10_000_000


def int128(value: int) -> pl.Expr:
    """A literal of 128 bits, so a product of quantity and cost never overflows."""
    return pl.lit(value, dtype=pl.Int128)


def value_cents(quantity_milli: pl.Expr, unit_cost_e6: pl.Expr) -> pl.Expr:
    """Value a non-negative quantity at a unit cost, rounded half up to the cent.

    Args:
        quantity_milli: Quantity in thousandths of the unit.
        unit_cost_e6: Unit cost in millionths of a peso; a null cost gives a null value, never zero.

    Returns:
        An Int64 expression in cents.
    """
    product = quantity_milli.cast(pl.Int128) * unit_cost_e6.cast(pl.Int128)
    return ((product + int128(_CENTS_DIVISOR // 2)) // int128(_CENTS_DIVISOR)).cast(pl.Int64)


def stock_on(movements: pl.DataFrame, as_of: date) -> pl.DataFrame:
    """Compute the stock of every product at the start of a day, from the ledger.

    Args:
        movements: The ledger per product and day (`MOVEMENT_SCHEMA`).
        as_of: Movements of this day and later are not counted.

    Returns:
        `product_id` and `stock_milli`, one row per product that ever moved.
    """
    return (
        movements.filter(pl.col("day") < as_of)
        .group_by("product_id")
        .agg(stock_milli=pl.col("quantity_milli").sum())
    )


def stock_day_sums(movements: pl.DataFrame, start: date, end: date) -> pl.DataFrame:
    """Add up the end-of-day stock of each product over the days `[start, end)`, without building every day.

    A movement before the window counts on all its days; one inside counts from its day to the end. The average stock
    is this sum divided by the number of days.

    Args:
        movements: The ledger per product and day (`MOVEMENT_SCHEMA`).
        start: First day of the window.
        end: First day after the window.

    Returns:
        `product_id` and `stock_day_sum_milli`, the sum of the daily stocks in thousandths times days.
    """
    days = (end - start).days
    remaining_days = (pl.lit(end) - pl.col("day")).dt.total_days()
    weight = pl.when(pl.col("day") < start).then(pl.lit(days)).otherwise(remaining_days)
    return (
        movements.filter(pl.col("day") < end)
        .group_by("product_id")
        .agg(stock_day_sum_milli=(pl.col("quantity_milli").cast(pl.Int128) * weight.cast(pl.Int128)).sum().cast(pl.Int64))
    )


def average_value_cents(stock_day_sum_milli: pl.Expr, unit_cost_e6: pl.Expr, days: int) -> pl.Expr:
    """Value the average stock of a window, rounded half up to the cent; a negative average is worth nothing.

    Args:
        stock_day_sum_milli: The sum of the daily stocks from `stock_day_sums`.
        unit_cost_e6: Unit cost in millionths of a peso; a null cost gives a null value.
        days: Number of days of the window.

    Returns:
        An Int64 expression in cents.
    """
    numerator = stock_day_sum_milli.clip(lower_bound=0).cast(pl.Int128) * unit_cost_e6.cast(pl.Int128)
    denominator = int128(days * _CENTS_DIVISOR)
    return ((int128(2) * numerator + denominator) // (int128(2) * denominator)).cast(pl.Int64)


def format_milli(milli: int) -> str:
    """Write thousandths as a quantity with three decimals, without floats; negatives keep their sign.

    Args:
        milli: A quantity in thousandths.

    Returns:
        For example `12.500` for 12,500 and `-0.250` for -250.
    """
    sign = "-" if milli < 0 else ""
    magnitude = abs(milli)
    return f"{sign}{magnitude // 1000}.{magnitude % 1000:03d}"
