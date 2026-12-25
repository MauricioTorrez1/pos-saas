"""HTTP endpoints of the outcome of the suggestions of the caller's own business (F5-09, ADR 0143).

The tenant comes from the core's answer about the owner token, never from the request. The sales come from
`ANALYTICS_SOURCE`, else `ANALYTICS_REGISTER_DB` (ADR 0119); the published forecasts from `ANALYTICS_FORECAST_DIR`.
"""

import os
from collections.abc import Callable
from datetime import date
from pathlib import Path
from typing import Annotated, Final

from fastapi import APIRouter, Depends, HTTPException, Query, status

from pos_analytics.assortment.output import frame_rows
from pos_analytics.baskets.margin import MAX_MIN_MARGIN_BP
from pos_analytics.baskets.report import DEFAULT_MIN_MARGIN_BP, ComboConfig
from pos_analytics.baskets.rules import MAX_DAYS, RuleConfig
from pos_analytics.forecast.artifacts import InvalidTenantError
from pos_analytics.forecast.series import TenantMismatchError
from pos_analytics.forecast.source_factory import AnySource, open_source
from pos_analytics.forecast.sources import SourceError
from pos_analytics.owner_auth import CallerCheck, require_owner

from .combos import DEFAULT_FOLLOW_DAYS, MAX_FOLLOW_DAYS, measure_combo_outcomes
from .forecasts import score_published_forecasts
from .promotions import measure_promotions

SOURCE_VARIABLE: Final = "ANALYTICS_SOURCE"
REGISTER_DB_VARIABLE: Final = "ANALYTICS_REGISTER_DB"
ARTIFACTS_VARIABLE: Final = "ANALYTICS_FORECAST_DIR"
MAX_ROWS: Final = 1000

router = APIRouter(prefix="/outcomes")


def get_outcome_source() -> AnySource:
    """Build the source from `ANALYTICS_SOURCE`, else from `ANALYTICS_REGISTER_DB`.

    Returns:
        A read-only source; a `postgres://` source reads its password from `ANALYTICS_DB_PASSWORD`.

    Raises:
        HTTPException: 503 when neither is set or the source is malformed, so the endpoints fail closed.
    """
    spec = os.environ.get(SOURCE_VARIABLE, "").strip() or os.environ.get(REGISTER_DB_VARIABLE, "").strip()
    if not spec:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, detail="outcomes_not_configured")
    try:
        return open_source(spec)
    except SourceError as error:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, detail="outcomes_not_configured") from error


def get_outcome_artifacts_root() -> Path:
    """Read the forecast artifact root from `ANALYTICS_FORECAST_DIR`.

    Returns:
        The root folder.

    Raises:
        HTTPException: 503 when it is not set, so the endpoint fails closed.
    """
    root = os.environ.get(ARTIFACTS_VARIABLE, "").strip()
    if not root:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, detail="forecast_not_configured")
    return Path(root)


@router.get("/forecasts")
def read_forecast_outcomes(
    caller: Annotated[CallerCheck, Depends(require_owner)],
    source: Annotated[AnySource, Depends(get_outcome_source)],
    artifacts_root: Annotated[Path, Depends(get_outcome_artifacts_root)],
    limit: Annotated[int, Query(ge=1, le=MAX_ROWS)] = MAX_ROWS,
    as_of: date | None = None,
) -> dict[str, object]:
    """Score every published forecast of the caller's business on the weeks that have closed since.

    Args:
        caller: Proof that the caller is an owner, with the tenant the core gave.
        source: Where the sales live.
        artifacts_root: Where the published forecasts live.
        limit: Most product rows to return, worst first.
        as_of: Day of the measurement; today when omitted.

    Returns:
        The summary with the trend, one row per scored version (oldest first) and one per product.

    Raises:
        HTTPException: 404 when nothing was published, 503 when the source cannot be read.
    """
    tenant_id = caller.tenant_id or ""
    report = _run(lambda: score_published_forecasts(tenant_id, source, artifacts_root, as_of or date.today()))
    return {"summary": report.summary, "versions": report.versions, "products": frame_rows(report.products, limit)}


@router.get("/combos")
def read_combo_outcomes(
    caller: Annotated[CallerCheck, Depends(require_owner)],
    source: Annotated[AnySource, Depends(get_outcome_source)],
    suggested_on: date,
    follow_days: Annotated[int, Query(ge=1, le=MAX_FOLLOW_DAYS)] = DEFAULT_FOLLOW_DAYS,
    days: Annotated[int, Query(ge=7, le=MAX_DAYS)] = 180,
    min_baskets: Annotated[int, Query(ge=2, le=10_000)] = 5,
    min_confidence: Annotated[float, Query(ge=0.0, le=1.0)] = 0.1,
    min_lift: Annotated[float, Query(ge=1.0, le=1_000.0)] = 1.2,
    min_margin_bp: Annotated[int, Query(ge=0, le=MAX_MIN_MARGIN_BP)] = DEFAULT_MIN_MARGIN_BP,
    as_of: date | None = None,
) -> dict[str, object]:
    """Check whether the combos suggested on `suggested_on` kept selling together afterwards.

    The thresholds are the ones `/combos` was asked with; the defaults match.

    Args:
        caller: Proof that the caller is an owner, with the tenant the core gave.
        source: Where the tickets live.
        suggested_on: The day the combos were suggested (`as_of` of `/combos`).
        follow_days: Days after the suggestion to measure.
        days: Window of tickets of the suggestion.
        min_baskets: Fewest tickets with both products.
        min_confidence: Fewest confidence.
        min_lift: Fewest lift; a pair that keeps it afterwards `held`.
        min_margin_bp: The owner's minimum margin in basis points.
        as_of: Day of the measurement; today when omitted.

    Returns:
        The summary and one row per suggested pair.

    Raises:
        HTTPException: 404 when there were no tickets to suggest from or the dates are out of order.
    """
    config = ComboConfig(
        RuleConfig(days=days, min_baskets_together=min_baskets, min_confidence=min_confidence, min_lift=min_lift),
        min_margin_bp=min_margin_bp,
    )
    tenant_id = caller.tenant_id or ""
    report = _run(
        lambda: measure_combo_outcomes(tenant_id, source, suggested_on, as_of or date.today(), config, follow_days)
    )
    return {"summary": report.summary, "pairs": frame_rows(report.pairs, MAX_ROWS)}


@router.get("/promotions")
def read_promotion_outcomes(
    caller: Annotated[CallerCheck, Depends(require_owner)],
    source: Annotated[AnySource, Depends(get_outcome_source)],
    as_of: date | None = None,
) -> dict[str, object]:
    """Measure the effect of each promotion of the caller's business on the sales and margin of its products.

    While the sales carry no promotion rule (before F3-14) the answer is 200 with `summary.status`
    `no_promotion_data` and a message, never a guess.

    Args:
        caller: Proof that the caller is an owner, with the tenant the core gave.
        source: Where the tickets live.
        as_of: Day of the measurement; today when omitted.

    Returns:
        The summary, one row per rule and one per rule and product.
    """
    tenant_id = caller.tenant_id or ""
    report = _run(lambda: measure_promotions(tenant_id, source, as_of or date.today()))
    return {"summary": report.summary, "rules": report.rules, "products": frame_rows(report.products, MAX_ROWS)}


def _run[T](analysis: Callable[[], T]) -> T:
    """Run the measurement and turn its failures into HTTP answers that reveal nothing of the data."""
    try:
        return analysis()
    except SourceError as error:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, detail="source_unavailable") from error
    except (TenantMismatchError, InvalidTenantError) as error:
        raise HTTPException(status.HTTP_500_INTERNAL_SERVER_ERROR, detail="tenant_mismatch") from error
    except FileNotFoundError as error:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="no_forecast") from error
    except ValueError as error:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="no_history") from error
