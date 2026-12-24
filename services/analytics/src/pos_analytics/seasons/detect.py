"""Seasonal products of one business and their next season (F5-05, ADR 0139).

The report reads the same daily demand as the forecast (`ANALYTICS_SOURCE`, ADR 0119) and answers two questions:

- which products have a yearly season, when its peak comes, how far above the usual week, and how many weeks before
  it demand starts rising; with fewer than two whole years it says `insufficient_history` instead of guessing;
- which days of the week the business is busiest, with eight complete weeks or more.

The busy days count selling products per day, not quantities, because pieces, meters and kilograms do not add up.
"""

from dataclasses import dataclass, field
from datetime import date, timedelta
from typing import Any, Final

import numpy as np
import polars as pl

from pos_analytics.forecast.series import TenantMismatchError, WeeklySeries, build_weekly_series
from pos_analytics.forecast.sources import DEMAND_SCHEMA, SalesSource

from .profile import CYCLE_WEEKS, AnnualProfile, ProfileConfig, annual_profile, whole_cycles

SEASONAL: Final = "seasonal"
NOT_SEASONAL: Final = "not_seasonal"
TOO_FEW_SALES: Final = "too_few_sales"
INSUFFICIENT_HISTORY: Final = "insufficient_history"
OK: Final = "ok"
WEEKDAYS: Final = ("monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday")
_DECIMALS: Final = 4

PRODUCT_COLUMNS: Final = {
    "product_id": pl.String,
    "unit": pl.String,
    "status": pl.String,
    "strength": pl.Float64,
    "consistency": pl.Float64,
    "peak_lift": pl.Float64,
    "lead_weeks": pl.Int64,
    "rise_starts_on": pl.Date,
    "peak_starts_on": pl.Date,
    "peak_ends_on": pl.Date,
    "weeks_until_rise": pl.Int64,
}


@dataclass(frozen=True)
class SeasonConfig:
    """What the seasons report asks of the history.

    Attributes:
        profile: Thresholds of the yearly profile.
        min_weekday_weeks: Complete weeks needed to describe the busy days of the week.
        weekday_window_weeks: Most recent weeks read for the busy days.
    """

    profile: ProfileConfig = field(default_factory=ProfileConfig)
    min_weekday_weeks: int = 8
    weekday_window_weeks: int = 26


@dataclass(frozen=True)
class SeasonReport:
    """Seasons of one business.

    Attributes:
        products: One row per product with the columns of `PRODUCT_COLUMNS`, seasonal ones first.
        summary: The history, whether it is enough, the counts, the yearly pattern of the business and its busy days.
    """

    products: pl.DataFrame
    summary: dict[str, Any]


def build_season_report(
    tenant_id: str, source: SalesSource, as_of: date, config: SeasonConfig | None = None
) -> SeasonReport:
    """Find the seasonal products of one business from its own sales before `as_of`.

    Args:
        tenant_id: The business; only its rows are read.
        source: Where its daily demand lives.
        as_of: The day of the report; its week is incomplete and left out, and the next season starts after it.
        config: Thresholds; the defaults of `SeasonConfig` when omitted.

    Returns:
        The report.

    Raises:
        TenantMismatchError: When the source returned a row of another tenant.
        ValueError: When the business has no sales before `as_of`.
    """
    config = config or SeasonConfig()
    demand = source.daily_demand(tenant_id).select(list(DEMAND_SCHEMA)).cast(DEMAND_SCHEMA)
    if demand.filter(pl.col("tenant_id") != tenant_id).height > 0:
        raise TenantMismatchError("rows of another tenant reached this analysis")
    demand = demand.filter(pl.col("day") < as_of)
    series = build_weekly_series(demand, tenant_id, as_of)
    required = config.profile.min_cycles * CYCLE_WEEKS
    enough = series.weeks >= required
    rows = [_product_row(series, row, as_of, config.profile, enough) for row in range(len(series.products))]
    products = pl.DataFrame(rows, schema=PRODUCT_COLUMNS, orient="row").sort(
        [pl.col("status") != SEASONAL, "weeks_until_rise", "product_id"], nulls_last=True
    )
    summary: dict[str, Any] = {
        "tenant_id": tenant_id,
        "as_of": as_of.isoformat(),
        "history": {
            "first_week": series.first_week.isoformat(),
            "end_week": series.end_week.isoformat(),
            "weeks": series.weeks,
            "required_weeks": required,
        },
        "annual_status": OK if enough else INSUFFICIENT_HISTORY,
        "annual_message": _annual_message(series.weeks, required),
        "products": products.height,
        "seasonal_products": products.filter(pl.col("status") == SEASONAL).height,
        "business_season": _business_season(demand, series, as_of, config.profile, enough),
        "weekdays": _weekdays(demand, series, config),
    }
    return SeasonReport(products, summary)


def _annual_message(weeks: int, required: int) -> str:
    """Say in plain words whether the history can show a yearly season."""
    if weeks >= required:
        return f"{weeks} complete weeks: enough to compare {whole_cycles(weeks)} whole years"
    return f"{weeks} complete weeks of the {required} needed to see a season repeat; no season is guessed"


def _product_row(
    series: WeeklySeries, row: int, as_of: date, config: ProfileConfig, enough: bool
) -> tuple[object, ...]:
    """Grade one product and, when it is seasonal, date its next season."""
    key = series.products[row]
    history = series.quantities[row]
    if not enough or _first_sale(history) > series.weeks - config.min_cycles * CYCLE_WEEKS:
        return (key.product_id, key.unit, INSUFFICIENT_HISTORY, *([None] * 8))
    profile = annual_profile(history, config)
    if profile is None:
        return (key.product_id, key.unit, TOO_FEW_SALES, *([None] * 8))
    status = SEASONAL if profile.is_seasonal else NOT_SEASONAL
    dates = _next_season(series, profile, as_of) if profile.is_seasonal else (None, None, None, None)
    return (
        key.product_id,
        key.unit,
        status,
        round(profile.strength, _DECIMALS),
        round(profile.consistency, _DECIMALS),
        round(profile.peak_lift, _DECIMALS),
        profile.lead_weeks if profile.is_seasonal else None,
        *dates,
    )


def _first_sale(history: np.ndarray) -> int:
    """Index of the first week with a sale, or the length of the history when there is none."""
    sold = np.flatnonzero(history > 0)
    return int(sold[0]) if sold.size else history.size


def _next_season(
    series: WeeklySeries, profile: AnnualProfile, as_of: date
) -> tuple[date | None, date | None, date | None, int | None]:
    """Dates of the next rise and peak after `as_of`, from the positions of the profile in the cycle.

    Position 0 of the cycle is the first week of the last whole cycles; the same position repeats every 52 weeks.
    """
    if profile.peak_start is None or profile.peak_end is None or profile.lead_weeks is None:
        return (None, None, None, None)
    origin = series.week_start(series.weeks - profile.cycles * CYCLE_WEEKS)
    peak_length = (profile.peak_end - profile.peak_start) % CYCLE_WEEKS
    rise = _next_on_or_after(origin, profile.peak_start - profile.lead_weeks, as_of - timedelta(weeks=peak_length + profile.lead_weeks))
    peak_start = rise + timedelta(weeks=profile.lead_weeks)
    peak_end = peak_start + timedelta(weeks=peak_length, days=6)
    weeks_until_rise = max(0, (rise - as_of).days // 7) if rise > as_of else 0
    return (rise, peak_start, peak_end, weeks_until_rise)


def _next_on_or_after(origin: date, position: int, threshold: date) -> date:
    """The first Monday at `position` of some cycle that falls on or after `threshold`."""
    candidate = origin + timedelta(weeks=position % CYCLE_WEEKS)
    while candidate < threshold:
        candidate += timedelta(weeks=CYCLE_WEEKS)
    while candidate - timedelta(weeks=CYCLE_WEEKS) >= threshold:
        candidate -= timedelta(weeks=CYCLE_WEEKS)
    return candidate


def _business_season(
    demand: pl.DataFrame, series: WeeklySeries, as_of: date, config: ProfileConfig, enough: bool
) -> dict[str, Any]:
    """The yearly pattern of the whole business, read from how many products it sells each week."""
    if not enough:
        return {"status": INSUFFICIENT_HISTORY}
    counts = (
        demand.filter(pl.col("day") < series.end_week)
        .with_columns(week=pl.col("day").dt.truncate("1w"))
        .group_by("week")
        .agg(lines=pl.len())
    )
    weekly = np.zeros(series.weeks)
    for week, lines in counts.iter_rows():
        weekly[(week - series.first_week).days // 7] = lines
    profile = annual_profile(weekly, config)
    if profile is None:
        return {"status": TOO_FEW_SALES}
    rise, peak_start, peak_end, weeks_until = (
        _next_season(series, profile, as_of) if profile.is_seasonal else (None, None, None, None)
    )
    return {
        "status": SEASONAL if profile.is_seasonal else NOT_SEASONAL,
        "strength": round(profile.strength, _DECIMALS),
        "consistency": round(profile.consistency, _DECIMALS),
        "peak_lift": round(profile.peak_lift, _DECIMALS),
        "rise_starts_on": None if rise is None else rise.isoformat(),
        "peak_starts_on": None if peak_start is None else peak_start.isoformat(),
        "peak_ends_on": None if peak_end is None else peak_end.isoformat(),
        "weeks_until_rise": weeks_until,
    }


def _weekdays(demand: pl.DataFrame, series: WeeklySeries, config: SeasonConfig) -> dict[str, Any]:
    """Share of the selling products of an average week that fall on each day, over the latest complete weeks."""
    weeks = min(series.weeks, config.weekday_window_weeks)
    if weeks < config.min_weekday_weeks:
        return {
            "status": INSUFFICIENT_HISTORY,
            "message": f"{series.weeks} complete weeks of the {config.min_weekday_weeks} needed",
        }
    start = series.week_start(series.weeks - weeks)
    recent = demand.filter((pl.col("day") >= start) & (pl.col("day") < series.end_week))
    matrix = np.zeros((weeks, 7))
    for day, lines in recent.group_by("day").agg(lines=pl.len()).iter_rows():
        matrix[(day - start).days // 7, day.weekday()] = lines
    totals = matrix.sum(axis=1, keepdims=True)
    active = totals[:, 0] > 0
    if active.sum() < config.min_weekday_weeks:
        return {"status": TOO_FEW_SALES}
    shares = matrix[active] / totals[active]
    profile = shares.mean(axis=0)
    remainder = shares - profile
    total_variance = float(np.var(shares))
    strength = 0.0 if total_variance <= 0 else max(0.0, 1.0 - float(np.var(remainder)) / total_variance)
    index = profile * 7
    return {
        "status": OK,
        "weeks": int(active.sum()),
        "strength": round(strength, _DECIMALS),
        "index": {name: round(float(value), _DECIMALS) for name, value in zip(WEEKDAYS, index, strict=True)},
        "busiest": WEEKDAYS[int(np.argmax(index))],
        "quietest": WEEKDAYS[int(np.argmin(index))],
    }
