"""Score the forecast, the combos and the seasons on the fixed evaluation set (F5-15, ADR 0139).

Every number comes from the committed synthetic set, so two runs of the same code give the same report, and a change
in the code is the only thing that can move it:

- forecast: the pipeline trains at two cut weeks and forecasts the next four; its WAPE and MAE are set against a naive
  forecast that repeats the last week (`wape_vs_naive` under 1 means it adds value);
- combos: precision and recall of the planted pairs, and whether the pair below the minimum margin was left out;
- seasons: precision and recall of the planted seasonal products, the miss in weeks of their peak and ramp, and
  whether the young business was told «not enough history» instead of a guess.
"""

import json
import tempfile
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from typing import Any, Final

import numpy as np
import polars as pl

from pos_analytics.baskets.report import ComboConfig, build_combo_report
from pos_analytics.forecast import PIPELINE_VERSION
from pos_analytics.forecast.series import ProductKey, build_weekly_series
from pos_analytics.forecast.sources import BASKET_SCHEMA, DEMAND_SCHEMA, PRODUCT_SCHEMA
from pos_analytics.forecast.training import TrainingConfig, train_tenant
from pos_analytics.seasons.detect import INSUFFICIENT_HISTORY, SEASONAL, build_season_report

from .generate import DATA_DIR, EVAL_SET_VERSION

FORECAST_HORIZON: Final = 4
FORECAST_CUTS: Final = (8, 4)
_TRAINED_AT: Final = datetime(2026, 12, 24, 12, 0, tzinfo=UTC)
_DECIMALS: Final = 4


class EvaluationSource:
    """The committed evaluation set, read like any other source: each call returns one tenant's rows only."""

    kind = "evaluation_set"

    def __init__(self, folder: Path) -> None:
        """Load a version folder of the set.

        Args:
            folder: For example `data/v1`, with `demand.csv`, `products.csv`, `baskets.csv` and `truth.json`.
        """
        self._demand = pl.read_csv(folder / "demand.csv", schema=DEMAND_SCHEMA)
        self._products = pl.read_csv(folder / "products.csv", schema=PRODUCT_SCHEMA)
        self._baskets = pl.read_csv(folder / "baskets.csv", schema=BASKET_SCHEMA)
        self.truth: dict[str, Any] = json.loads((folder / "truth.json").read_text(encoding="utf-8"))

    def daily_demand(self, tenant_id: str) -> pl.DataFrame:
        """Daily demand of one tenant, with the columns of `DEMAND_SCHEMA`."""
        return self._demand.filter(pl.col("tenant_id") == tenant_id)

    def products(self, tenant_id: str) -> pl.DataFrame:
        """Catalog of one tenant, with the columns of `PRODUCT_SCHEMA`."""
        return self._products.filter(pl.col("tenant_id") == tenant_id)

    def basket_lines(self, tenant_id: str) -> pl.DataFrame:
        """Ticket lines of one tenant, with the columns of `BASKET_SCHEMA`."""
        return self._baskets.filter(pl.col("tenant_id") == tenant_id)

    def end_of(self, tenant_id: str) -> date:
        """The Monday after the last complete week of a tenant's history."""
        last: date = self.daily_demand(tenant_id)["day"].max()  # type: ignore[assignment]
        return last - timedelta(days=last.weekday()) + timedelta(weeks=1)


@dataclass(frozen=True)
class EvaluationReport:
    """The scores of one run on the evaluation set.

    Attributes:
        metrics: Flat metric name to value, the numbers the gate compares.
        details: The same per tenant, for a person reading why a number moved.
    """

    metrics: dict[str, float]
    details: dict[str, Any]

    def as_document(self) -> dict[str, Any]:
        """The report as JSON-ready content."""
        return {"eval_set": EVAL_SET_VERSION, "pipeline_version": PIPELINE_VERSION, "metrics": self.metrics,
                "details": self.details}


def evaluate(folder: Path | None = None) -> EvaluationReport:
    """Score the current code on a version of the evaluation set.

    Args:
        folder: The version folder; `data/v1` of this package when omitted.

    Returns:
        The report.
    """
    source = EvaluationSource(folder or DATA_DIR / EVAL_SET_VERSION)
    forecast_metrics, forecast_details = _score_forecast(source)
    combo_metrics, combo_details = _score_combos(source)
    season_metrics, season_details = _score_seasons(source)
    metrics = {**forecast_metrics, **combo_metrics, **season_metrics}
    return EvaluationReport(
        {name: round(value, _DECIMALS) for name, value in metrics.items()},
        {"forecast": forecast_details, "combos": combo_details, "seasons": season_details},
    )


def _score_forecast(source: EvaluationSource) -> tuple[dict[str, float], dict[str, Any]]:
    """Train at each cut, forecast four weeks and grade them against what was sold, with a naive forecast beside."""
    totals = {"error": 0.0, "naive_error": 0.0, "actual": 0.0, "cells": 0}
    details: dict[str, Any] = {}
    with tempfile.TemporaryDirectory(prefix="pos-evaluation-") as folder:
        for tenant_id in source.truth["seasons"]:
            tenant = {"error": 0.0, "naive_error": 0.0, "actual": 0.0, "cells": 0}
            end = source.end_of(tenant_id)
            full = build_weekly_series(source.daily_demand(tenant_id), tenant_id, end)
            rows = {key: index for index, key in enumerate(full.products)}
            for cut in FORECAST_CUTS:
                as_of = end - timedelta(weeks=cut)
                result = train_tenant(tenant_id, source, Path(folder), TrainingConfig(horizon=FORECAST_HORIZON),
                                      as_of=as_of, now=_TRAINED_AT)
                _add_cut(tenant, result.forecast, full.quantities, rows, (as_of - full.first_week).days // 7)
            details[tenant_id] = _forecast_scores(tenant)
            for name in totals:
                totals[name] += tenant[name]
    overall = _forecast_scores(totals)
    metrics = {f"forecast.{name}": value for name, value in overall.items() if value is not None}
    return metrics, details


def _add_cut(totals: dict[str, float], forecast: dict[str, Any], actual: np.ndarray, rows: dict[ProductKey, int],
             cut_index: int) -> None:
    """Add the misses of one cut: the published forecast and the naive one, against the weeks that followed."""
    for product in forecast["products"]:
        row = rows.get(ProductKey(product["product_id"], product["unit"]))
        if row is None:
            continue
        truth = actual[row, cut_index : cut_index + FORECAST_HORIZON]
        predicted = np.array([week["quantity_milli"] for week in product["weeks"]][: truth.size], dtype=np.float64)
        naive = np.full(truth.size, actual[row, cut_index - 1])
        totals["error"] += float(np.abs(truth - predicted).sum())
        totals["naive_error"] += float(np.abs(truth - naive).sum())
        totals["actual"] += float(truth.sum())
        totals["cells"] += truth.size


def _forecast_scores(totals: dict[str, float]) -> dict[str, float | None]:
    """WAPE and mean absolute error per product-week (in units) of the pipeline and of the naive forecast."""
    actual, cells = totals["actual"], totals["cells"]
    wape = totals["error"] / actual if actual else None
    naive = totals["naive_error"] / actual if actual else None
    return {
        "wape": None if wape is None else round(wape, _DECIMALS),
        "naive_wape": None if naive is None else round(naive, _DECIMALS),
        "wape_vs_naive": None if not wape or not naive else round(wape / naive, _DECIMALS),
        "mae_units": None if not cells else round(totals["error"] / cells / 1_000, _DECIMALS),
    }


def _score_combos(source: EvaluationSource) -> tuple[dict[str, float], dict[str, Any]]:
    """Run the combos of the basket tenant with the default thresholds and compare them with the planted pairs."""
    truth = source.truth["combos"]
    tenant_id = truth["tenant_id"]
    report = build_combo_report(tenant_id, source, source.end_of(tenant_id), ComboConfig())
    found = {tuple(sorted(pair)) for pair in report.combos.select("product_a", "product_b").iter_rows()}
    expected = {tuple(pair) for pair in truth["expected_pairs"]}
    below = {tuple(pair) for pair in truth["below_margin_pairs"]}
    hits = found & expected
    precision = len(hits) / len(found) if found else 0.0
    recall = len(hits) / len(expected) if expected else 1.0
    leaked = found & below
    return (
        {"combos.precision": precision, "combos.recall": recall,
         "combos.below_margin_left_out": 0.0 if leaked else 1.0},
        {"found": sorted(map(list, found)), "expected": sorted(map(list, expected)), "below_margin_shown": sorted(map(list, leaked))},
    )


def _score_seasons(source: EvaluationSource) -> tuple[dict[str, float], dict[str, Any]]:
    """Run the seasons of every tenant and compare them with the planted ones."""
    true_positive = false_positive = false_negative = 0
    peak_errors: list[int] = []
    lead_errors: list[int] = []
    honest = True
    details: dict[str, Any] = {}
    for tenant_id, truth in source.truth["seasons"].items():
        end = source.end_of(tenant_id)
        report = build_season_report(tenant_id, source, end)
        products = {row["product_id"]: row for row in report.products.iter_rows(named=True)}
        if not truth["enough_history"]:
            said_so = report.summary["annual_status"] == INSUFFICIENT_HISTORY and not any(
                row["status"] == SEASONAL for row in products.values()
            )
            honest = honest and said_so
            details[tenant_id] = {"said_insufficient_history": said_so}
            continue
        planted = truth["seasonal_products"]
        found = {product_id for product_id, row in products.items() if row["status"] == SEASONAL}
        true_positive += len(found & set(planted))
        false_positive += len(found - set(planted))
        false_negative += len(set(planted) - found)
        for product_id in sorted(found & set(planted)):
            row, expected = products[product_id], planted[product_id]
            peak_errors.append(_week_distance(row["peak_starts_on"].isocalendar().week, expected["peak_start_week"]))
            lead_errors.append(abs(row["lead_weeks"] - expected["lead_weeks"]))
        details[tenant_id] = {"found": sorted(found), "planted": sorted(planted),
                              "busiest_weekday": report.summary["weekdays"].get("busiest")}
    precision = true_positive / (true_positive + false_positive) if true_positive + false_positive else 0.0
    recall = true_positive / (true_positive + false_negative) if true_positive + false_negative else 1.0
    return (
        {
            "seasons.precision": precision,
            "seasons.recall": recall,
            "seasons.peak_week_error": float(np.mean(peak_errors)) if peak_errors else 52.0,
            "seasons.lead_week_error": float(np.mean(lead_errors)) if lead_errors else 52.0,
            "seasons.insufficient_history_said": 1.0 if honest else 0.0,
        },
        details,
    )


def _week_distance(found: int, expected: int) -> int:
    """Weeks between two ISO weeks of the year, the short way around."""
    distance = abs(found - expected) % 52
    return min(distance, 52 - distance)
