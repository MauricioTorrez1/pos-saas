"""HTTP endpoint that serves the published forecast of the caller's own business (F5-10, ADR 0114).

The tenant comes from the core's answer about the token, never from the request, so an owner can only read the
forecast of their own business. The endpoint reads the stored `forecast.json`; it never trains nor touches sales.
"""

import os
from pathlib import Path
from typing import Annotated, Final, Literal

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel

from pos_analytics.owner_auth import CallerCheck, require_owner

from .artifacts import FORECAST_FILE, METADATA_FILE, InvalidTenantError, latest_version_dir, read_json

ARTIFACTS_VARIABLE: Final = "ANALYTICS_FORECAST_DIR"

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


class SegmentChoice(BaseModel):
    """The method that serves a segment and why."""

    segment: str
    products: int
    method: str
    reason: str
    baseline_wape: float | None
    challenger_wape: float | None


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


@router.get("/demand-forecast")
def read_demand_forecast(
    caller: Annotated[CallerCheck, Depends(require_owner)],
    artifacts_root: Annotated[Path, Depends(get_artifacts_root)],
) -> DemandForecastResponse:
    """Return the forecast per product of the caller's business, as its latest training published it.

    Args:
        caller: Proof that the caller is an owner, with the tenant the core gave.
        artifacts_root: Where the forecasts live.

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
    return DemandForecastResponse(
        tenant_id=tenant_id,
        model_version=forecast["model_version"],
        trained_at=forecast["trained_at"],
        first_week=forecast["first_week"],
        horizon_weeks=forecast["horizon_weeks"],
        insufficient_history=metadata["insufficient_history"],
        segments=[SegmentChoice(**segment) for segment in metadata["segments"]],
        products=[_product(product) for product in forecast["products"]],
    )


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
