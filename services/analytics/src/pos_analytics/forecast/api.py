"""HTTP endpoint that serves the published forecast of the caller's own business (F5-10, ADR 0114).

The tenant comes from the core's answer about the token, never from the request, so an owner can only read the
forecast of their own business. The endpoint reads the stored `forecast.json`; it never trains nor touches sales.
"""

import os
from pathlib import Path
from typing import Annotated, Any, Final, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel

from pos_analytics.explanations.builders import forecast_suggestion
from pos_analytics.explanations.explainer import Explainer, default_explainer
from pos_analytics.explanations.names import NameSource, NoNames, RegisterProductNames
from pos_analytics.explanations.rows import DEFAULT_EXPLAIN_LIMIT, MAX_EXPLAIN_LIMIT
from pos_analytics.explanations.suggestion import Explanation
from pos_analytics.owner_auth import CallerCheck, require_owner

from .artifacts import FORECAST_FILE, METADATA_FILE, InvalidTenantError, latest_version_dir, read_json
from .sources import SourceError

ARTIFACTS_VARIABLE: Final = "ANALYTICS_FORECAST_DIR"
REGISTER_DB_VARIABLE: Final = "ANALYTICS_REGISTER_DB"

router = APIRouter()


class ForecastWeek(BaseModel):
    """Forecast of one week for one product.

    Attributes:
        week_start: Monday of the week.
        quantity_milli: Expected quantity, in thousandths of the product's unit.
        quantity: The same quantity with three decimals, as text.
        low_milli: Lower end of the usual range, when the backtest measured it.
        high_milli: Upper end of the usual range, when the backtest measured it.
    """

    week_start: str
    quantity_milli: int
    quantity: str
    low_milli: int | None
    high_milli: int | None


class ProductForecast(BaseModel):
    """Forecast of one product."""

    product_id: str
    unit: Literal["piece", "meter", "kilogram", "liter"]
    segment: str
    method: str
    weeks: list[ForecastWeek]
    explanation: Explanation | None = None


class SegmentChoice(BaseModel):
    """The method that serves a segment and why."""

    segment: str
    products: int
    method: str
    reason: str
    baseline_wape: float | None
    challenger_wape: float | None


class SegmentHealth(BaseModel):
    """How the champion of a segment compares with its best baseline in the backtest.

    Attributes:
        segment: The demand segment.
        products: How many products fall in it.
        champion: The method that serves it: `challenger` or the name of a baseline.
        reason: Why it won, for example `insufficient_history` or `baseline_not_beaten`.
        baseline_method: The best baseline of the segment.
        baseline_wape: Its backtest WAPE, when it could be measured.
        challenger_wape: The challenger's backtest WAPE, when it was trained and measured.
    """

    segment: str
    products: int
    champion: str
    reason: str
    baseline_method: str
    baseline_wape: float | None
    challenger_wape: float | None


class ModelHealthResponse(BaseModel):
    """What an owner checks about the published forecast model of their business (ADR 0114, ADR 0124)."""

    tenant_id: str
    model_version: str
    trained_at: str
    history_weeks: int
    min_history_weeks: int
    insufficient_history: bool
    products: int
    segments: list[SegmentHealth]


class DemandForecastResponse(BaseModel):
    """The published forecast of a business."""

    tenant_id: str
    model_version: str
    trained_at: str
    first_week: str
    horizon_weeks: int
    insufficient_history: bool
    segments: list[SegmentChoice]
    products: list[ProductForecast]


def get_artifacts_root() -> Path:
    """Read the artifact root from `ANALYTICS_FORECAST_DIR`.

    Returns:
        The root folder.

    Raises:
        HTTPException: 503 when it is not set, so the endpoint fails closed.
    """
    root = os.environ.get(ARTIFACTS_VARIABLE, "").strip()
    if not root:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, detail="forecast_not_configured")
    return Path(root)


def get_forecast_names() -> NameSource:
    """Read product names from `ANALYTICS_REGISTER_DB` when it is set; without it the explanations say "Este producto"."""
    path = os.environ.get(REGISTER_DB_VARIABLE, "").strip()
    return RegisterProductNames(Path(path)) if path else NoNames()


def get_forecast_explainer() -> Explainer:
    """The explainer of this process (F5-07, ADR 0120); tests replace it."""
    return default_explainer()


@router.get("/demand-forecast")
def read_demand_forecast(
    caller: Annotated[CallerCheck, Depends(require_owner)],
    artifacts_root: Annotated[Path, Depends(get_artifacts_root)],
    names: Annotated[NameSource, Depends(get_forecast_names)],
    explainer: Annotated[Explainer, Depends(get_forecast_explainer)],
    explain: bool = False,
    explain_limit: Annotated[int, Query(ge=1, le=MAX_EXPLAIN_LIMIT)] = DEFAULT_EXPLAIN_LIMIT,
) -> DemandForecastResponse:
    """Return the forecast per product of the caller's business, as its latest training published it.

    Args:
        caller: Proof that the caller is an owner, with the tenant the core gave.
        artifacts_root: Where the forecasts live.
        names: Where the product names come from, for the explanations.
        explainer: Writes the explanations.
        explain: Add `explanation` about the first forecast week to the first products.
        explain_limit: How many products to explain, up to 50.

    Returns:
        The forecast per product and the choice of method per segment.

    Raises:
        HTTPException: 404 when the business was never trained.
    """
    tenant_id = caller.tenant_id or ""
    try:
        version_dir = latest_version_dir(artifacts_root, tenant_id)
    except InvalidTenantError as error:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="no_forecast") from error
    if version_dir is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="no_forecast")
    forecast = read_json(version_dir / FORECAST_FILE)
    metadata = read_json(version_dir / METADATA_FILE)
    if forecast.get("tenant_id") != tenant_id or metadata.get("tenant_id") != tenant_id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="no_forecast")
    products = [_product(product) for product in forecast["products"]]
    if explain:
        _explain_products(tenant_id, products, names, explainer, explain_limit)
    return DemandForecastResponse(
        tenant_id=tenant_id,
        model_version=forecast["model_version"],
        trained_at=forecast["trained_at"],
        first_week=forecast["first_week"],
        horizon_weeks=forecast["horizon_weeks"],
        insufficient_history=metadata["insufficient_history"],
        segments=[SegmentChoice(**segment) for segment in metadata["segments"]],
        products=products,
    )


@router.get("/model-health")
def read_model_health(
    caller: Annotated[CallerCheck, Depends(require_owner)],
    artifacts_root: Annotated[Path, Depends(get_artifacts_root)],
) -> ModelHealthResponse:
    """Return how the published model of the caller's business was made and how it did in the backtest.

    It reads only the `metadata.json` of the latest version: the champion and the baseline of each segment, their WAPE,
    the weeks of history and the day of the last training.

    Args:
        caller: Proof that the caller is an owner, with the tenant the core gave.
        artifacts_root: Where the forecasts live.

    Returns:
        The health of the model.

    Raises:
        HTTPException: 404 when the business was never trained.
    """
    tenant_id = caller.tenant_id or ""
    metadata = _published_metadata(artifacts_root, tenant_id)
    return ModelHealthResponse(
        tenant_id=tenant_id,
        model_version=metadata["model_version"],
        trained_at=metadata["trained_at"],
        history_weeks=metadata["training_window"]["weeks"],
        min_history_weeks=metadata["config"]["min_history_weeks"],
        insufficient_history=metadata["insufficient_history"],
        products=metadata["products"],
        segments=[
            SegmentHealth(
                segment=item["segment"],
                products=item["products"],
                champion=item["method"],
                reason=item["reason"],
                baseline_method=item["baseline_method"],
                baseline_wape=item["baseline_wape"],
                challenger_wape=item["challenger_wape"],
            )
            for item in metadata["segments"]
        ],
    )


def _published_metadata(artifacts_root: Path, tenant_id: str) -> dict[str, Any]:
    """Read the `metadata.json` of the tenant's published version, or answer 404 when there is none of its own."""
    try:
        version_dir = latest_version_dir(artifacts_root, tenant_id)
    except InvalidTenantError as error:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="no_forecast") from error
    if version_dir is None or not (version_dir / METADATA_FILE).is_file():
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="no_forecast")
    metadata = read_json(version_dir / METADATA_FILE)
    if metadata.get("tenant_id") != tenant_id:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="no_forecast")
    return metadata


def _explain_products(
    tenant_id: str, products: list[ProductForecast], names: NameSource, explainer: Explainer, limit: int
) -> None:
    """Add the explanation of the first forecast week to the first products that have one."""
    chosen = [product for product in products if product.weeks][:limit]
    try:
        known = names.names(tenant_id, [product.product_id for product in chosen])
    except SourceError:
        known = {}
    suggestions = [
        forecast_suggestion(tenant_id, product.model_dump(), known.get(product.product_id)) for product in chosen
    ]
    for product, explanation in zip(chosen, explainer.explain_many(suggestions), strict=True):
        product.explanation = explanation


def _product(product: dict[str, object]) -> ProductForecast:
    """Convert a stored product forecast, adding the quantity as text with three decimals."""
    weeks = [ForecastWeek(**week, quantity=format_milli(week["quantity_milli"])) for week in product["weeks"]]  # type: ignore[union-attr]
    return ProductForecast(
        product_id=product["product_id"],  # type: ignore[arg-type]
        unit=product["unit"],  # type: ignore[arg-type]
        segment=product["segment"],  # type: ignore[arg-type]
        method=product["method"],  # type: ignore[arg-type]
        weeks=weeks,
    )


def format_milli(milli: int) -> str:
    """Write thousandths as a quantity with three decimals, without floats.

    Args:
        milli: A non-negative quantity in thousandths.

    Returns:
        For example `12.500` for 12,500.
    """
    return f"{milli // 1000}.{milli % 1000:03d}"
