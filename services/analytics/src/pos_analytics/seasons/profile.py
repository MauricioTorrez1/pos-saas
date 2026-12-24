"""The annual profile of one weekly series: the math of the seasons, with no data access (F5-05, ADR 0139).

A season is only claimed when it was seen repeat: the history is cut into whole cycles of 52 weeks counted back from
its end, each cycle is divided by its own average (so growth or decline of the business does not look like a season),
and the cycles are averaged into one profile. Two numbers decide whether that profile is a season or noise:

- strength: the share of the week-to-week variation that the profile explains, `1 - var(remainder) / var(series)`;
- consistency: the mean correlation between the smoothed cycles, which says whether every year peaked alike.

Nothing here is random, so the same history always gives the same profile.
"""

from dataclasses import dataclass
from typing import Final

import numpy as np

CYCLE_WEEKS: Final = 52


@dataclass(frozen=True)
class ProfileConfig:
    """Thresholds that turn a profile into a season.

    Attributes:
        min_cycles: Whole years that must be seen; with one year a peak cannot be told from a one-off.
        smoothing_weeks: Width of the centered circular moving average of each cycle (odd).
        min_strength: Fewest share of the variation the profile must explain.
        min_consistency: Fewest mean correlation between the cycles.
        peak_lift: Fewest lift of the highest week, as a fraction, for the year to have a peak at all. The peak is the
            run of weeks at half its height or more (full width at half maximum), so the climb before it is the ramp.
        min_selling_weeks_per_cycle: Fewest weeks with sales in every cycle; fewer is too sparse to read a season.
        max_lead_weeks: Longest ramp before the peak that is reported.
    """

    min_cycles: int = 2
    smoothing_weeks: int = 3
    min_strength: float = 0.3
    min_consistency: float = 0.5
    peak_lift: float = 0.25
    min_selling_weeks_per_cycle: int = 8
    max_lead_weeks: int = 12


@dataclass(frozen=True)
class AnnualProfile:
    """The averaged year of one series and whether it is a season.

    Attributes:
        cycles: Whole cycles used.
        index: 52 values, the smoothed average week of the cycle over the average week (1.0 is usual).
        strength: Share of the variation the profile explains, 0 to 1.
        consistency: Mean correlation between the smoothed cycles, -1 to 1.
        is_seasonal: Whether strength, consistency and the peak all pass the thresholds.
        peak_start: Position in the cycle of the first week of the peak, when there is one.
        peak_end: Position of its last week, inclusive; it may be lower than `peak_start` across the year's end.
        peak_lift: The highest index minus one, for example 0.8 for 80 % above the usual week.
        lead_weeks: Weeks before the peak in which demand already climbs, 0 when it jumps at once.
    """

    cycles: int
    index: np.ndarray
    strength: float
    consistency: float
    is_seasonal: bool
    peak_start: int | None
    peak_end: int | None
    peak_lift: float
    lead_weeks: int | None


def whole_cycles(weeks: int) -> int:
    """How many whole cycles of 52 weeks fit in a history.

    Args:
        weeks: Complete weeks of history.

    Returns:
        The count, 0 under a year.
    """
    return max(0, weeks) // CYCLE_WEEKS


def annual_profile(history: np.ndarray, config: ProfileConfig | None = None) -> AnnualProfile | None:
    """Average the last whole cycles of a weekly series into one year and grade it.

    Args:
        history: Weekly quantities, oldest first.
        config: Thresholds; the defaults of `ProfileConfig` when omitted.

    Returns:
        The profile, or `None` when there are fewer whole cycles than `min_cycles` or some cycle is too sparse.
    """
    config = config or ProfileConfig()
    cycles = whole_cycles(history.size)
    if cycles < config.min_cycles:
        return None
    matrix = np.asarray(history[history.size - cycles * CYCLE_WEEKS :], dtype=np.float64).reshape(cycles, CYCLE_WEEKS)
    if ((matrix > 0).sum(axis=1) < config.min_selling_weeks_per_cycle).any():
        return None
    normalized = matrix / matrix.mean(axis=1, keepdims=True)
    smoothed = np.vstack([_circular_smooth(row, config.smoothing_weeks) for row in normalized])
    index = smoothed.mean(axis=0)
    strength = _strength(normalized, index)
    consistency = _consistency(smoothed)
    peak = _peak(index, config.peak_lift)
    lift = float(index.max() - 1.0)
    seasonal = strength >= config.min_strength and consistency >= config.min_consistency and peak is not None
    if peak is None:
        return AnnualProfile(cycles, index, strength, consistency, False, None, None, lift, None)
    start, end = peak
    lead = _lead_weeks(index, start, config.max_lead_weeks)
    return AnnualProfile(cycles, index, strength, consistency, seasonal, start, end, lift, lead)


def seasonal_factors(profile: AnnualProfile | None, positions: np.ndarray) -> np.ndarray:
    """The index of some positions of the cycle, flat (all ones) unless the profile is a season.

    Args:
        profile: The graded profile, or `None` when there was none.
        positions: Positions in the cycle, any integers (taken modulo 52).

    Returns:
        One factor per position.
    """
    if profile is None or not profile.is_seasonal:
        return np.ones(positions.size)
    return profile.index[np.mod(positions, CYCLE_WEEKS)]


def _circular_smooth(row: np.ndarray, width: int) -> np.ndarray:
    """Centered moving average that wraps around the year, so week 52 is next to week 1."""
    if width <= 1:
        return row.copy()
    half = width // 2
    padded = np.concatenate([row[-half:], row, row[:half]])
    return np.convolve(padded, np.full(width, 1.0 / width), mode="valid")


def _strength(normalized: np.ndarray, index: np.ndarray) -> float:
    """Share of the variation of the normalized weeks that the profile explains, floored at zero."""
    total = float(np.var(normalized))
    if total <= 0:
        return 0.0
    remainder = normalized - index
    return max(0.0, 1.0 - float(np.var(remainder)) / total)


def _consistency(smoothed: np.ndarray) -> float:
    """Mean Pearson correlation of every pair of smoothed cycles; a flat cycle correlates with nothing."""
    correlations = []
    for first in range(smoothed.shape[0]):
        for second in range(first + 1, smoothed.shape[0]):
            a, b = smoothed[first], smoothed[second]
            if np.std(a) == 0 or np.std(b) == 0:
                correlations.append(0.0)
            else:
                correlations.append(float(np.corrcoef(a, b)[0, 1]))
    return float(np.mean(correlations)) if correlations else 0.0


def _peak(index: np.ndarray, lift: float) -> tuple[int, int] | None:
    """The run of weeks around the highest one at half its height or more, wrapping around the year."""
    top = int(np.argmax(index))
    if index[top] < 1.0 + lift:
        return None
    above = index >= 1.0 + max(lift, (index[top] - 1.0) / 2)
    if above.all():
        return None
    start = top
    while above[(start - 1) % CYCLE_WEEKS]:
        start = (start - 1) % CYCLE_WEEKS
    end = top
    while above[(end + 1) % CYCLE_WEEKS]:
        end = (end + 1) % CYCLE_WEEKS
    return start, end


def _lead_weeks(index: np.ndarray, peak_start: int, limit: int) -> int:
    """Weeks before the peak in which the profile already climbs above the usual week, one after the other."""
    lead = 0
    current = peak_start
    while lead < limit:
        previous = (current - 1) % CYCLE_WEEKS
        if index[previous] >= index[current] or index[previous] <= 1.0:
            break
        lead += 1
        current = previous
    return lead
