"""Score every published forecast of a tenant against the sales of the weeks that have closed since (F5-09, ADR 0143).

Training publishes each forecast in its own version folder and never deletes an older one (ADR 0114), so the
folders are the history: each `forecast.json` is what the owner was shown, with its version. A week is scored only
once it has closed (its Sunday is before `as_of`). The naive forecast repeats the last week the model saw, the same
yardstick as the fixed evaluation set (ADR 0139): `wape_vs_naive` under 1 means the forecast added value.

Nothing here trains, writes or reads another tenant's folder.
"""

from dataclasses import dataclass
from datetime import date, timedelta
from pathlib import Path
from typing import Any, Final

import polars as pl

from pos_analytics.forecast.artifacts import FORECAST_FILE, TENANT_ID_PATTERN, read_json, tenant_dir
from pos_analytics.forecast.series import TenantMismatchError
from pos_analytics.forecast.sources import DEMAND_SCHEMA, SalesSource

IMPROVING: Final = "improving"
WORSENING: Final = "worsening"
STEADY: Final = "steady"
NOT_ENOUGH_VERSIONS: Final = "not_enough_versions"

# The latest scored version must beat the average of the ones before by this share to count as a change.
TREND_TOLERANCE: Final = 0.05
TREND_WINDOW: Final = 4
_DECIMALS: Final = 4
_MILLI: Final = 1_000

PRODUCT_COLUMNS: Final = {
    "product_id": pl.String,
    "unit": pl.String,
    "versions": pl.Int64,
    "weeks_scored": pl.Int64,
    "actual_milli": pl.Int64,
    "forecast_milli": pl.Int64,
    "wape": pl.Float64,
    "naive_wape": pl.Float64,
    "wape_vs_naive": pl.Float64,
    "mae_units": pl.Float64,
}


@dataclass(frozen=True)
class ForecastOutcomeReport:
    """How the published forecasts of a business did.

    Attributes:
        versions: One row per published version with at least one closed week, oldest first.
        products: One row per product, over every scored version, worst WAPE first.
        summary: The whole business, the trend between versions and what could not be scored.
    """

    versions: list[dict[str, Any]]
    products: pl.DataFrame
    summary: dict[str, Any]


@dataclass
class _Misses:
    """Absolute misses of the forecast and of the naive one, added up over product-weeks, in thousandths."""

    error: float = 0.0
    naive_error: float = 0.0
    actual: float = 0.0
    forecast: float = 0.0
    cells: int = 0

    def add(self, other: "_Misses") -> None:
        self.error += other.error
        self.naive_error += other.naive_error
        self.actual += other.actual
        self.forecast += other.forecast
        self.cells += other.cells

    def scores(self) -> dict[str, float | None]:
        wape = self.error / self.actual if self.actual else None
        naive = self.naive_error / self.actual if self.actual else None
        return {
            "wape": _rounded(wape),
            "naive_wape": _rounded(naive),
            "wape_vs_naive": _rounded(wape / naive) if wape is not None and naive else None,
            "mae_units": _rounded(self.error / self.cells / _MILLI) if self.cells else None,
        }


def score_published_forecasts(
    tenant_id: str, source: SalesSource, artifacts_root: Path, as_of: date
) -> ForecastOutcomeReport:
    """Compare every published forecast of one tenant with what it then sold.

    Args:
        tenant_id: The business; only its folder and its sales are read.
        source: Where its sales come from.
        artifacts_root: The artifact root of the forecast (`ANALYTICS_FORECAST_DIR`).
        as_of: The day of the measurement; only the weeks that ended before it are scored.

    Returns:
        The versions, the products and the summary.

    Raises:
        InvalidTenantError: When the tenant id could be read as a path.
        TenantMismatchError: When the source returned rows of another tenant.
        FileNotFoundError: When the tenant has no published forecast.
    """
    documents = _published_forecasts(artifacts_root, tenant_id)
    if not documents:
        raise FileNotFoundError("the tenant has no published forecast")
    actual = _weekly_actual(source, tenant_id)
    business = _Misses()
    per_product: dict[tuple[str, str], tuple[_Misses, set[str]]] = {}
    versions: list[dict[str, Any]] = []
    pending = 0
    for document in documents:
        misses, product_misses = _score_version(document, actual, as_of)
        if misses.cells == 0:
            pending += 1
            continue
        business.add(misses)
        for key, item in product_misses.items():
            total, seen = per_product.setdefault(key, (_Misses(), set()))
            total.add(item)
            seen.add(document["model_version"])
        versions.append(_version_row(document, misses))
    summary = {
        "tenant_id": tenant_id,
        "as_of": as_of.isoformat(),
        "published_versions": len(documents),
        "scored_versions": len(versions),
        "versions_waiting_for_a_closed_week": pending,
        **business.scores(),
        "trend": _trend(versions),
    }
    return ForecastOutcomeReport(versions, _product_frame(per_product), summary)


def _published_forecasts(root: Path, tenant_id: str) -> list[dict[str, Any]]:
    """Read every version folder of the tenant that holds a forecast, oldest version first."""
    folder = tenant_dir(root, tenant_id)
    if not folder.is_dir():
        return []
    documents = []
    for version_dir in sorted(folder.iterdir()):
        path = version_dir / FORECAST_FILE
        if not TENANT_ID_PATTERN.fullmatch(version_dir.name) or not path.is_file():
            continue
        document = read_json(path)
        if document.get("tenant_id") != tenant_id:
            raise TenantMismatchError("a forecast of another tenant sits in this tenant's folder")
        document.setdefault("model_version", version_dir.name)
        documents.append(document)
    return documents


def _weekly_actual(source: SalesSource, tenant_id: str) -> dict[tuple[str, str, date], int]:
    """Add up the sales of the tenant per product, unit and Monday of the week."""
    demand = source.daily_demand(tenant_id).select(list(DEMAND_SCHEMA)).cast(DEMAND_SCHEMA)
    if demand.filter(pl.col("tenant_id") != tenant_id).height > 0:
        raise TenantMismatchError("rows of another tenant reached this measurement")
    weekly = (
        demand.with_columns(week=pl.col("day").dt.truncate("1w"))
        .group_by("product_id", "unit", "week")
        .agg(pl.col("quantity_milli").sum())
    )
    return {(row[0], row[1], row[2]): row[3] for row in weekly.iter_rows()}


def _score_version(
    document: dict[str, Any], actual: dict[tuple[str, str, date], int], as_of: date
) -> tuple[_Misses, dict[tuple[str, str], _Misses]]:
    """Score the closed weeks of one version, with the naive forecast of the week before its first one."""
    last_seen_week = date.fromisoformat(document["first_week"]) - timedelta(weeks=1)
    total = _Misses()
    per_product: dict[tuple[str, str], _Misses] = {}
    for product in document["products"]:
        key = (product["product_id"], product["unit"])
        naive = actual.get((*key, last_seen_week), 0)
        misses = _Misses()
        for week in product["weeks"]:
            week_start = date.fromisoformat(week["week_start"])
            if week_start + timedelta(weeks=1) > as_of:
                continue
            sold = actual.get((*key, week_start), 0)
            predicted = week["quantity_milli"]
            misses.error += abs(sold - predicted)
            misses.naive_error += abs(sold - naive)
            misses.actual += sold
            misses.forecast += predicted
            misses.cells += 1
        if misses.cells:
            per_product[key] = misses
            total.add(misses)
    return total, per_product


def _version_row(document: dict[str, Any], misses: _Misses) -> dict[str, Any]:
    """One row of the history: the version, when it was trained and how it did."""
    return {
        "model_version": document["model_version"],
        "trained_at": document.get("trained_at"),
        "first_week": document["first_week"],
        "horizon_weeks": document.get("horizon_weeks"),
        "product_weeks_scored": misses.cells,
        "actual_milli": round(misses.actual),
        "forecast_milli": round(misses.forecast),
        **misses.scores(),
    }


def _trend(versions: list[dict[str, Any]]) -> str:
    """Whether the latest scored version beat the naive forecast by more than the ones before it did."""
    ratios = [row["wape_vs_naive"] for row in versions if row["wape_vs_naive"] is not None]
    if len(ratios) < 2:
        return NOT_ENOUGH_VERSIONS
    latest = ratios[-1]
    earlier = ratios[-1 - TREND_WINDOW : -1]
    average = sum(earlier) / len(earlier)
    if latest < average * (1 - TREND_TOLERANCE):
        return IMPROVING
    if latest > average * (1 + TREND_TOLERANCE):
        return WORSENING
    return STEADY


def _product_frame(per_product: dict[tuple[str, str], tuple[_Misses, set[str]]]) -> pl.DataFrame:
    """One row per product with its scores over every version, worst WAPE first."""
    rows = [
        {
            "product_id": product_id,
            "unit": unit,
            "versions": len(seen),
            "weeks_scored": misses.cells,
            "actual_milli": round(misses.actual),
            "forecast_milli": round(misses.forecast),
            **misses.scores(),
        }
        for (product_id, unit), (misses, seen) in per_product.items()
    ]
    frame = pl.DataFrame(rows, schema=PRODUCT_COLUMNS)
    return frame.sort(["wape", "product_id", "unit"], descending=[True, False, False], nulls_last=True)


def _rounded(value: float | None) -> float | None:
    """Round a score for the report."""
    return None if value is None else round(value, _DECIMALS)
