"""Rolling-origin backtesting: pretend to stand at several past weeks, forecast what came next, and measure the miss.

Every origin only sees the weeks before it, so no method is graded on data it learned from.
"""

from collections.abc import Callable
from dataclasses import dataclass
from datetime import date, timedelta

import numpy as np

from .baselines import BASELINES
from .challenger import Challenger

# Takes the products-by-weeks history before an origin and the horizon; returns products by horizon, or None when the
# method cannot forecast that history (for example last year's weeks without a year of data).
type MatrixForecaster = Callable[[np.ndarray, int], np.ndarray | None]


@dataclass(frozen=True)
class BacktestConfig:
    """How the backtest walks through the past.

    Attributes:
        horizon: Weeks forecast from each origin.
        origins: How many origins, one week apart, ending at the latest one that still has `horizon` weeks after it.
        min_train_weeks: Weeks of history before the first origin.
    """

    horizon: int = 4
    origins: int = 6
    min_train_weeks: int = 4


@dataclass(frozen=True)
class BacktestPlan:
    """The origins of one backtest.

    Attributes:
        origins: Index of the first forecast week of each origin.
        horizon: Weeks forecast from each, shortened when the history is short.
    """

    origins: tuple[int, ...]
    horizon: int


@dataclass(frozen=True)
class ProductErrors:
    """What one method missed per product, added over every origin and week.

    Attributes:
        absolute_error: Sum of |actual - forecast| per product, in thousandths.
        actual: Sum of the actual quantities per product, in thousandths.
    """

    absolute_error: np.ndarray
    actual: np.ndarray


def plan_backtest(weeks: int, config: BacktestConfig) -> BacktestPlan:
    """Choose the origins for a history of `weeks` weeks.

    Args:
        weeks: Complete weeks of history.
        config: How to walk through them.

    Returns:
        The origins, empty when the history is too short for even one week of forecast.
    """
    horizon = min(config.horizon, weeks - config.min_train_weeks)
    if horizon < 1:
        return BacktestPlan((), 0)
    last = weeks - horizon
    first = max(config.min_train_weeks, last - config.origins + 1)
    return BacktestPlan(tuple(range(first, last + 1)), horizon)


def run_backtest(quantities: np.ndarray, plan: BacktestPlan, forecaster: MatrixForecaster) -> ProductErrors | None:
    """Forecast from every origin of the plan and add up the misses per product.

    Args:
        quantities: Products by weeks, in thousandths.
        plan: The origins.
        forecaster: The method under test.

    Returns:
        The errors, or `None` when the method could not forecast from some origin or there were no origins.
    """
    if not plan.origins:
        return None
    absolute_error = np.zeros(quantities.shape[0])
    actual = np.zeros(quantities.shape[0])
    for origin in plan.origins:
        forecast = forecaster(quantities[:, :origin], plan.horizon)
        if forecast is None:
            return None
        truth = quantities[:, origin : origin + plan.horizon]
        absolute_error += np.abs(truth - forecast).sum(axis=1)
        actual += truth.sum(axis=1)
    return ProductErrors(absolute_error, actual)


def wape(errors: ProductErrors, rows: np.ndarray) -> float | None:
    """Weighted absolute percentage error of some products: total miss over total actual demand.

    Unlike averaging a percentage per product, a week without sales does not divide by zero, and products that sell
    more weigh more.

    Args:
        errors: The misses of one method.
        rows: Boolean mask or indices of the products to grade together.

    Returns:
        The WAPE as a fraction (0.25 is 25 %), or `None` when those products sold nothing in the backtest.
    """
    actual = float(errors.actual[rows].sum())
    if actual <= 0:
        return None
    return float(errors.absolute_error[rows].sum()) / actual


def baseline_forecaster(name: str) -> MatrixForecaster:
    """Apply one baseline to every product.

    Args:
        name: A key of `BASELINES`.

    Returns:
        The forecaster, which answers `None` if the baseline cannot forecast some product.
    """
    method = BASELINES[name]

    def forecast(history: np.ndarray, horizon: int) -> np.ndarray | None:
        rows = [method(row, horizon) for row in history]
        if any(row is None for row in rows):
            return None
        return np.vstack(rows) if rows else np.zeros((0, horizon))  # type: ignore[arg-type]

    return forecast


def challenger_forecaster(first_week: date, seed: int) -> MatrixForecaster:
    """Train a fresh challenger at every origin, on the weeks before it only.

    Args:
        first_week: Monday of the first week of the history.
        seed: Random seed of the model.

    Returns:
        The forecaster, which answers `None` when an origin has too little history to train.
    """

    def forecast(history: np.ndarray, horizon: int) -> np.ndarray | None:
        challenger = Challenger(seed)
        if not challenger.fit(history, first_week):
            return None
        return challenger.forecast(history, first_week + timedelta(weeks=history.shape[1]), horizon)

    return forecast
