"""The challenger: one gradient boosting model per tenant, trained on all its products at once.

Quantities enter the model in whole units (thousandths divided by 1,000) and leave it the same way. A Poisson loss
fits counts that are often zero and never negative.
"""

import math
from datetime import date, timedelta
from pathlib import Path
from typing import Final

import joblib
import numpy as np
from sklearn.ensemble import HistGradientBoostingRegressor

LAGS: Final = (1, 2, 3, 4, 8, 12)
FEATURES: Final = (
    *(f"lag_{lag}" for lag in LAGS),
    "mean_4",
    "mean_12",
    "mean_all",
    "share_selling_12",
    "weeks_since_sale",
    "week_of_year_sin",
    "week_of_year_cos",
    "month",
)
FIRST_TARGET_WEEK: Final = 4
MIN_TRAINING_ROWS: Final = 100
MILLI: Final = 1000.0


def feature_matrix(history: np.ndarray, target_week: date) -> np.ndarray:
    """Describe every product just before a week, with nothing that happened in or after it.

    Args:
        history: Products by weeks, in whole units, ending the week before `target_week`.
        target_week: Monday of the week being predicted.

    Returns:
        One row per product with the columns of `FEATURES`; a missing lag is NaN, which the model handles.
    """
    products, weeks = history.shape
    columns = [history[:, weeks - lag] if weeks >= lag else np.full(products, np.nan) for lag in LAGS]
    selling = history[:, -12:] > 0
    last_sale = np.where(selling.any(axis=1), selling.shape[1] - 1 - np.argmax(selling[:, ::-1], axis=1), np.nan)
    week_of_year = target_week.isocalendar().week
    angle = 2 * math.pi * week_of_year / 52.0
    columns += [
        history[:, -4:].mean(axis=1),
        history[:, -12:].mean(axis=1),
        history.mean(axis=1),
        selling.mean(axis=1),
        np.where(np.isnan(last_sale), 12.0, selling.shape[1] - 1 - last_sale),
        np.full(products, math.sin(angle)),
        np.full(products, math.cos(angle)),
        np.full(products, float(target_week.month)),
    ]
    return np.column_stack(columns)


class Challenger:
    """Gradient boosting over calendar and lag features, deterministic for a seed."""

    def __init__(self, seed: int) -> None:
        """Create an untrained challenger.

        Args:
            seed: Random seed, recorded in the metadata so a run can be repeated.
        """
        self._model = HistGradientBoostingRegressor(
            loss="poisson",
            learning_rate=0.05,
            max_iter=200,
            max_leaf_nodes=15,
            min_samples_leaf=20,
            l2_regularization=1.0,
            early_stopping=False,
            random_state=seed,
        )

    def fit(self, quantities: np.ndarray, first_week: date) -> bool:
        """Learn from every week of every product of one tenant.

        Args:
            quantities: Products by weeks, in thousandths.
            first_week: Monday of the first column.

        Returns:
            `False` when there are too few weeks to learn from, and the model stays untrained.
        """
        history = quantities / MILLI
        rows: list[np.ndarray] = []
        targets: list[np.ndarray] = []
        for week in range(FIRST_TARGET_WEEK, history.shape[1]):
            rows.append(feature_matrix(history[:, :week], first_week + timedelta(weeks=week)))
            targets.append(history[:, week])
        if not rows or sum(len(target) for target in targets) < MIN_TRAINING_ROWS:
            return False
        self._model.fit(np.vstack(rows), np.concatenate(targets))
        return True

    def forecast(self, quantities: np.ndarray, next_week: date, horizon: int) -> np.ndarray:
        """Forecast week by week, feeding each forecast back as the newest week.

        Args:
            quantities: Products by weeks, in thousandths, ending the week before `next_week`.
            next_week: Monday of the first forecast week.
            horizon: Weeks to forecast.

        Returns:
            Products by `horizon` weeks, in thousandths, never negative.
        """
        history = quantities / MILLI
        forecasts = np.zeros((history.shape[0], horizon))
        for step in range(horizon):
            predicted = self._model.predict(feature_matrix(history, next_week + timedelta(weeks=step)))
            forecasts[:, step] = np.maximum(predicted, 0.0)
            history = np.column_stack([history, forecasts[:, step]])
        return forecasts * MILLI

    def save(self, path: Path) -> None:
        """Write the trained model to a file of the tenant's artifact folder.

        Args:
            path: Where to write it. Only this service writes there, because loading runs code from the file.
        """
        joblib.dump(self._model, path)

    @classmethod
    def load(cls, path: Path) -> "Challenger":
        """Read a model this service trained.

        Args:
            path: A file written by `save`, inside the artifact folder of the same tenant.

        Returns:
            The trained challenger.
        """
        challenger = cls(seed=0)
        challenger._model = joblib.load(path)
        return challenger
