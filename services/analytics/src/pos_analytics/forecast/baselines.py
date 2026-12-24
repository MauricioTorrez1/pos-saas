"""Baseline forecasts and the demand segments that choose between them.

Every function takes the history of one product (weekly quantities, oldest first) and returns a flat or seasonal
forecast of `horizon` weeks. They need no training, so they always exist, even for a business that opened last week.
"""

from collections.abc import Callable
from typing import Final, Literal

import numpy as np

from pos_analytics.seasons.profile import CYCLE_WEEKS, annual_profile, seasonal_factors, whole_cycles

type Segment = Literal["no_demand", "smooth", "erratic", "intermittent", "lumpy"]
type BaselineMethod = Callable[[np.ndarray, int], np.ndarray | None]

SEGMENTS: Final[tuple[Segment, ...]] = ("no_demand", "smooth", "erratic", "intermittent", "lumpy")

# Syntetos and Boylan cut-offs: demand that arrives less often than every 1.32 periods is intermittent, and sizes
# whose squared coefficient of variation reaches 0.49 are erratic.
ADI_CUTOFF: Final = 1.32
CV2_CUTOFF: Final = 0.49

SMOOTHING_ALPHA: Final = 0.1
TSB_BETA: Final = 0.1
SEASON_WEEKS: Final = 52


def classify(history: np.ndarray) -> Segment:
    """Put a product in a demand segment by how often and how evenly it sells.

    Args:
        history: Weekly quantities, oldest first.

    Returns:
        `no_demand` without any sale, else `smooth`, `erratic`, `intermittent` or `lumpy`.
    """
    sizes = history[history > 0]
    if sizes.size == 0:
        return "no_demand"
    average_interval = history.size / sizes.size
    squared_variation = float(np.var(sizes) / np.mean(sizes) ** 2)
    if average_interval < ADI_CUTOFF:
        return "smooth" if squared_variation < CV2_CUTOFF else "erratic"
    return "intermittent" if squared_variation < CV2_CUTOFF else "lumpy"


def zero(history: np.ndarray, horizon: int) -> np.ndarray:
    """Forecast nothing, for products that never sold."""
    return np.zeros(horizon)


def moving_average_4(history: np.ndarray, horizon: int) -> np.ndarray | None:
    """Forecast the average of the last 4 weeks."""
    return _moving_average(history, horizon, 4)


def moving_average_12(history: np.ndarray, horizon: int) -> np.ndarray | None:
    """Forecast the average of the last 12 weeks, or of every week when there are fewer."""
    return _moving_average(history, horizon, 12)


def seasonal_naive(history: np.ndarray, horizon: int) -> np.ndarray | None:
    """Forecast what sold in the same weeks one year earlier.

    Returns:
        The forecast, or `None` with less than a year of history.
    """
    if history.size < SEASON_WEEKS:
        return None
    start = history.size - SEASON_WEEKS
    return np.array([history[start + step % SEASON_WEEKS] for step in range(horizon)], dtype=np.float64)


def croston(history: np.ndarray, horizon: int) -> np.ndarray:
    """Croston's method: smooth the size of the sales and the weeks between them apart, and forecast their ratio.

    Args:
        history: Weekly quantities, oldest first.
        horizon: Weeks to forecast.

    Returns:
        A flat forecast of the average quantity per week.
    """
    sales = np.flatnonzero(history > 0)
    if sales.size == 0:
        return np.zeros(horizon)
    size = float(history[sales[0]])
    interval = float(sales[0] + 1)
    for previous, current in zip(sales[:-1], sales[1:], strict=True):
        size += SMOOTHING_ALPHA * (history[current] - size)
        interval += SMOOTHING_ALPHA * ((current - previous) - interval)
    return np.full(horizon, size / interval)


def tsb(history: np.ndarray, horizon: int) -> np.ndarray:
    """Teunter-Syntetos-Babai: like Croston, but the chance of selling is updated every week, so a product that stopped
    selling fades out instead of keeping its old forecast.

    Args:
        history: Weekly quantities, oldest first.
        horizon: Weeks to forecast.

    Returns:
        A flat forecast of the chance of selling times the usual size.
    """
    sales = np.flatnonzero(history > 0)
    if sales.size == 0:
        return np.zeros(horizon)
    size = float(history[sales[0]])
    probability = 1.0 / (sales[0] + 1)
    for quantity in history[sales[0] + 1 :]:
        sold = quantity > 0
        probability += TSB_BETA * (float(sold) - probability)
        if sold:
            size += SMOOTHING_ALPHA * (quantity - size)
    return np.full(horizon, probability * size)


def seasonal_average(history: np.ndarray, horizon: int) -> np.ndarray | None:
    """The 12-week average with the product's yearly season on top, when it has one (F5-05, ADR 0139).

    The last 12 weeks are divided by their seasonal index, so a busy month does not raise the level, and each forecast
    week is multiplied by its own index. A product without a season (or too sparse to tell) gets the plain average.

    Returns:
        The forecast, or `None` with less than two whole years, where no season can be told from noise.
    """
    if whole_cycles(history.size) < 2:
        return None
    profile = annual_profile(history)
    origin = history.size - whole_cycles(history.size) * CYCLE_WEEKS
    window = min(12, history.size)
    past = seasonal_factors(profile, np.arange(history.size - window, history.size) - origin)
    level = float(np.mean(history[-window:] / np.maximum(past, 0.05)))
    future = seasonal_factors(profile, np.arange(history.size, history.size + horizon) - origin)
    return level * future


BASELINES: Final[dict[str, BaselineMethod]] = {
    "zero": zero,
    "moving_average_4": moving_average_4,
    "moving_average_12": moving_average_12,
    "seasonal_naive": seasonal_naive,
    "seasonal_average": seasonal_average,
    "croston": croston,
    "tsb": tsb,
}

# Steady products compare averages, last year's weeks and the average with its season; intermittent ones compare Croston and TSB.
CANDIDATES: Final[dict[Segment, tuple[str, ...]]] = {
    "no_demand": ("zero",),
    "smooth": ("moving_average_4", "moving_average_12", "seasonal_naive", "seasonal_average"),
    "erratic": ("moving_average_4", "moving_average_12", "seasonal_naive", "seasonal_average"),
    "intermittent": ("croston", "tsb"),
    "lumpy": ("croston", "tsb"),
}

# Used when no backtest can tell the candidates apart.
DEFAULT_BASELINE: Final[dict[Segment, str]] = {
    "no_demand": "zero",
    "smooth": "moving_average_4",
    "erratic": "moving_average_12",
    "intermittent": "croston",
    "lumpy": "tsb",
}


def _moving_average(history: np.ndarray, horizon: int, window: int) -> np.ndarray | None:
    """Average the last `window` weeks, or all of them when there are fewer; `None` without history."""
    if history.size == 0:
        return None
    return np.full(horizon, float(np.mean(history[-window:])))
