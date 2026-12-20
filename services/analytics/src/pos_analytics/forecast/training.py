"""Train, gate and publish the forecast of one tenant, and forecast again with a published model.

Champion and challenger: the baselines are always computed and graded; the gradient boosting challenger replaces them
in a segment only when its backtest WAPE is lower by at least `min_improvement`. Too little history means baselines
only, said so in the metadata.
"""

import os
import subprocess
from dataclasses import asdict, dataclass, field
from datetime import UTC, date, datetime
from pathlib import Path
from typing import Any, Final

import numpy as np

from . import PIPELINE_VERSION
from .artifacts import CHALLENGER_FILE, FORECAST_FILE, METADATA_FILE, latest_version_dir, publish, read_json
from .artifacts import tenant_dir, version_path
from .backtest import BacktestConfig, BacktestPlan, ProductErrors, baseline_forecaster, challenger_forecaster
from .backtest import plan_backtest, run_backtest, wape
from .baselines import BASELINES, CANDIDATES, DEFAULT_BASELINE, SEGMENTS, Segment, classify
from .challenger import FEATURES, Challenger
from .series import WeeklySeries, build_weekly_series
from .sources import SalesSource

CHALLENGER: Final = "challenger"
GIT_SHA_VARIABLE: Final = "GIT_SHA"


@dataclass(frozen=True)
class TrainingConfig:
    """Settings of a training run, all recorded in the metadata.

    Attributes:
        horizon: Weeks of the published forecast.
        backtest: How the methods are graded.
        min_history_weeks: Below this, only baselines are used and the challenger is not even trained.
        min_improvement: How much lower, as a fraction, the challenger's WAPE must be to replace the baseline.
        seed: Random seed of the challenger.
    """

    horizon: int = 4
    backtest: BacktestConfig = field(default_factory=BacktestConfig)
    min_history_weeks: int = 12
    min_improvement: float = 0.05
    seed: int = 42


@dataclass(frozen=True)
class SegmentDecision:
    """Which method serves a product segment, and why.

    Attributes:
        segment: The demand segment.
        products: How many products of the tenant fall in it.
        method: `challenger` or the name of a baseline.
        reason: `challenger_beats_baseline`, `baseline_not_beaten`, `insufficient_history`, `challenger_not_trained`,
            `no_demand_in_backtest` or `no_demand`.
        baseline_method: The best baseline of the segment.
        baseline_wape: Its backtest WAPE, when it could be measured.
        challenger_wape: The challenger's backtest WAPE, when it was trained and measured.
    """

    segment: Segment
    products: int
    method: str
    reason: str
    baseline_method: str
    baseline_wape: float | None
    challenger_wape: float | None


@dataclass(frozen=True)
class TrainingResult:
    """What a training run published.

    Attributes:
        version_dir: Folder of the new version.
        metadata: Content of its `metadata.json`.
        forecast: Content of its `forecast.json`.
    """

    version_dir: Path
    metadata: dict[str, Any]
    forecast: dict[str, Any]


def train_tenant(
    tenant_id: str,
    source: SalesSource,
    artifacts_root: Path,
    config: TrainingConfig | None = None,
    as_of: date | None = None,
    now: datetime | None = None,
) -> TrainingResult:
    """Train the forecast of one tenant from its own sales only, and publish it in its own folder.

    Args:
        tenant_id: The business to train.
        source: Where its sales come from.
        artifacts_root: The artifact root of the service.
        config: Settings of the run; the defaults of `TrainingConfig` when omitted.
        as_of: The day of the training; the week holding it is incomplete and left out. Defaults to after the last sale.
        now: The moment recorded as `trained_at`; the current time when omitted.

    Returns:
        What was published.

    Raises:
        InvalidTenantError: When the tenant id could be read as a path.
        TenantMismatchError: When the source returned rows of another tenant.
        ValueError: When the tenant has no sales.
    """
    config = config or TrainingConfig()
    tenant_dir(artifacts_root, tenant_id)
    series = build_weekly_series(source.daily_demand(tenant_id), tenant_id, as_of)
    segments = np.array([classify(row) for row in series.quantities], dtype=object)
    plan = plan_backtest(series.weeks, config.backtest)
    baseline_errors = {name: run_backtest(series.quantities, plan, baseline_forecaster(name)) for name in BASELINES}
    enough_history = series.weeks >= config.min_history_weeks
    challenger_errors = (
        run_backtest(series.quantities, plan, challenger_forecaster(series.first_week, config.seed))
        if enough_history
        else None
    )
    decisions = [
        _decide(segment, segments == segment, baseline_errors, challenger_errors, enough_history, config)
        for segment in SEGMENTS
        if (segments == segment).any()
    ]
    challenger = _fit_final_challenger(series, decisions, config.seed)
    errors = {**baseline_errors, CHALLENGER: challenger_errors}
    mean_errors = _mean_weekly_errors(series, segments, decisions, errors, plan)
    trained_at = (now or datetime.now(UTC)).astimezone(UTC)
    model_version = f"{series.end_week:%Y%m%d}-{trained_at:%Y%m%dT%H%M%SZ}"
    forecast = _forecast_document(series, segments, decisions, challenger, config.horizon, mean_errors)
    forecast.update(model_version=model_version, trained_at=trained_at.isoformat())
    metadata = _metadata(series, source, config, plan, decisions, baseline_errors, challenger_errors, segments)
    metadata.update(
        model_version=model_version, trained_at=trained_at.isoformat(), challenger_trained=challenger is not None
    )
    version_dir = version_path(artifacts_root, tenant_id, model_version)
    version_dir.mkdir(parents=True, exist_ok=True)
    if challenger is not None:
        challenger.save(version_dir / CHALLENGER_FILE)
    publish(artifacts_root, tenant_id, model_version, {METADATA_FILE: metadata, FORECAST_FILE: forecast})
    return TrainingResult(version_dir, metadata, forecast)


def predict(tenant_id: str, source: SalesSource, artifacts_root: Path, as_of: date | None = None) -> dict[str, Any]:
    """Forecast again with the published model of a tenant, on its newest sales, without retraining.

    Each segment keeps the method its training chose; a product that changed segment takes that segment's method.

    Args:
        tenant_id: The business.
        source: Where its sales come from.
        artifacts_root: The artifact root of the service.
        as_of: The day of the forecast; defaults to after the last sale.

    Returns:
        A forecast document like the `forecast.json` of a training run.

    Raises:
        FileNotFoundError: When the tenant has no published model.
    """
    version_dir = latest_version_dir(artifacts_root, tenant_id)
    if version_dir is None:
        raise FileNotFoundError("the tenant has no published forecast model")
    metadata = read_json(version_dir / METADATA_FILE)
    previous = read_json(version_dir / FORECAST_FILE)
    series = build_weekly_series(source.daily_demand(tenant_id), tenant_id, as_of)
    segments = np.array([classify(row) for row in series.quantities], dtype=object)
    decisions = [_decision_from_metadata(item) for item in metadata["segments"]]
    known = {decision.segment for decision in decisions}
    decisions += [_default_decision(segment) for segment in SEGMENTS if segment not in known]
    challenger_path = version_dir / CHALLENGER_FILE
    challenger = Challenger.load(challenger_path) if challenger_path.is_file() else None
    product_errors = {(item["product_id"], item["unit"]): item.get("mean_weekly_error_milli") for item in previous["products"]}
    mean_errors = [product_errors.get((key.product_id, key.unit)) for key in series.products]
    forecast = _forecast_document(series, segments, decisions, challenger, previous["horizon_weeks"], mean_errors)
    forecast.update(model_version=metadata["model_version"], trained_at=metadata["trained_at"])
    return forecast


def resolve_git_sha() -> str:
    """Find the commit of the code that trains, for the metadata.

    Returns:
        `GIT_SHA` from the environment (set by the image build), else `git rev-parse HEAD`, else `unknown`.
    """
    from_environment = os.environ.get(GIT_SHA_VARIABLE, "").strip()
    if from_environment:
        return from_environment
    try:
        completed = subprocess.run(
            ["git", "rev-parse", "HEAD"],
            cwd=Path(__file__).parent,
            capture_output=True,
            text=True,
            timeout=5,
            check=True,
        )
    except (OSError, subprocess.SubprocessError):
        return "unknown"
    return completed.stdout.strip() or "unknown"


def _decide(
    segment: Segment,
    rows: np.ndarray,
    baseline_errors: dict[str, ProductErrors | None],
    challenger_errors: ProductErrors | None,
    enough_history: bool,
    config: TrainingConfig,
) -> SegmentDecision:
    """Pick the best baseline of a segment, then let the challenger replace it only if it clearly wins."""
    products = int(rows.sum())
    if segment == "no_demand":
        return SegmentDecision(segment, products, "zero", "no_demand", "zero", None, None)
    scored = [
        (name, score)
        for name in CANDIDATES[segment]
        if (errors := baseline_errors[name]) is not None and (score := wape(errors, rows)) is not None
    ]
    baseline_method, baseline_wape = (
        min(scored, key=lambda item: item[1]) if scored else (DEFAULT_BASELINE[segment], None)
    )
    challenger_wape = wape(challenger_errors, rows) if challenger_errors is not None else None

    def baseline(reason: str) -> SegmentDecision:
        return SegmentDecision(
            segment, products, baseline_method, reason, baseline_method, baseline_wape, challenger_wape
        )

    if not enough_history:
        return baseline("insufficient_history")
    if challenger_errors is None:
        return baseline("challenger_not_trained")
    if challenger_wape is None or baseline_wape is None:
        return baseline("no_demand_in_backtest")
    if challenger_wape < baseline_wape * (1 - config.min_improvement):
        return SegmentDecision(
            segment, products, CHALLENGER, "challenger_beats_baseline", baseline_method, baseline_wape, challenger_wape
        )
    return baseline("baseline_not_beaten")


def _default_decision(segment: Segment) -> SegmentDecision:
    """The decision for a segment the training never saw: its default baseline."""
    return SegmentDecision(segment, 0, DEFAULT_BASELINE[segment], "segment_not_in_training", DEFAULT_BASELINE[segment], None, None)


def _decision_from_metadata(item: dict[str, Any]) -> SegmentDecision:
    """Read back a decision stored by `train_tenant`."""
    return SegmentDecision(**item)


def _fit_final_challenger(series: WeeklySeries, decisions: list[SegmentDecision], seed: int) -> Challenger | None:
    """Train the challenger on the whole history, only when some segment will use it."""
    if not any(decision.method == CHALLENGER for decision in decisions):
        return None
    challenger = Challenger(seed)
    return challenger if challenger.fit(series.quantities, series.first_week) else None


def _mean_weekly_errors(
    series: WeeklySeries,
    segments: np.ndarray,
    decisions: list[SegmentDecision],
    errors: dict[str, ProductErrors | None],
    plan: BacktestPlan,
) -> list[float | None]:
    """The average weekly miss of each product with the method of its segment, which becomes its margin of error."""
    method_of = {decision.segment: decision.method for decision in decisions}
    weeks_graded = len(plan.origins) * plan.horizon
    result: list[float | None] = []
    for row in range(len(series.products)):
        method_errors = errors.get(method_of[segments[row]])
        result.append(None if method_errors is None or weeks_graded == 0 else float(method_errors.absolute_error[row]) / weeks_graded)
    return result


def _forecast_document(
    series: WeeklySeries,
    segments: np.ndarray,
    decisions: list[SegmentDecision],
    challenger: Challenger | None,
    horizon: int,
    mean_errors: list[float | None],
) -> dict[str, Any]:
    """Forecast every product with the method of its segment, in thousandths of its unit, with a margin of error."""
    method_of = {decision.segment: decision.method for decision in decisions}
    challenger_forecast = (
        challenger.forecast(series.quantities, series.end_week, horizon) if challenger is not None else None
    )
    products = []
    for row, key in enumerate(series.products):
        segment = segments[row]
        method = method_of[segment]
        if method == CHALLENGER and challenger_forecast is None:
            method = DEFAULT_BASELINE[segment]
        values = challenger_forecast[row] if method == CHALLENGER else BASELINES[method](series.quantities[row], horizon)
        if values is None:
            method = DEFAULT_BASELINE[segment]
            values = BASELINES[method](series.quantities[row], horizon)
        margin = mean_errors[row]
        products.append(
            {
                "product_id": key.product_id,
                "unit": key.unit,
                "segment": segment,
                "method": method,
                "mean_weekly_error_milli": None if margin is None else round(margin),
                "weeks": [_week(series.week_start(series.weeks + step), value, margin) for step, value in enumerate(values)],  # type: ignore[arg-type]
            }
        )
    return {
        "tenant_id": series.tenant_id,
        "first_week": series.end_week.isoformat(),
        "horizon_weeks": horizon,
        "products": products,
    }


def _week(week_start: date, value: float, margin: float | None) -> dict[str, Any]:
    """One forecast week, rounded to whole thousandths; the range is the forecast plus or minus the usual miss."""
    quantity = max(0, round(value))
    return {
        "week_start": week_start.isoformat(),
        "quantity_milli": quantity,
        "low_milli": None if margin is None else max(0, round(value - margin)),
        "high_milli": None if margin is None else round(value + margin),
    }


def _metadata(
    series: WeeklySeries,
    source: SalesSource,
    config: TrainingConfig,
    plan: BacktestPlan,
    decisions: list[SegmentDecision],
    baseline_errors: dict[str, ProductErrors | None],
    challenger_errors: ProductErrors | None,
    segments: np.ndarray,
) -> dict[str, Any]:
    """Everything needed to tell later how a version was made and how well it did."""
    metrics: dict[str, dict[str, float | None]] = {}
    for decision in decisions:
        rows = segments == decision.segment
        scores = {name: wape(errors, rows) if errors is not None else None for name, errors in baseline_errors.items()}
        scores[CHALLENGER] = wape(challenger_errors, rows) if challenger_errors is not None else None
        metrics[decision.segment] = {name: _rounded(score) for name, score in scores.items()}
    return {
        "tenant_id": series.tenant_id,
        "pipeline_version": PIPELINE_VERSION,
        "git_sha": resolve_git_sha(),
        "source": source.kind,
        "training_window": {
            "first_week": series.first_week.isoformat(),
            "end_week": series.end_week.isoformat(),
            "weeks": series.weeks,
        },
        "products": len(series.products),
        "insufficient_history": series.weeks < config.min_history_weeks,
        "config": {
            "horizon_weeks": config.horizon,
            "min_history_weeks": config.min_history_weeks,
            "min_improvement": config.min_improvement,
            "seed": config.seed,
            "backtest": asdict(config.backtest),
        },
        "challenger_model": "HistGradientBoostingRegressor(loss=poisson)",
        "features": list(FEATURES),
        "backtest": {
            "metric": "wape",
            "origins": [series.week_start(origin).isoformat() for origin in plan.origins],
            "horizon_weeks": plan.horizon,
            "wape_by_segment": metrics,
        },
        "segments": [
            {**asdict(decision), "baseline_wape": _rounded(decision.baseline_wape), "challenger_wape": _rounded(decision.challenger_wape)}
            for decision in decisions
        ],
    }


def _rounded(value: float | None) -> float | None:
    """Keep four decimals of a metric, enough to compare and stable to print."""
    return None if value is None else round(value, 4)
