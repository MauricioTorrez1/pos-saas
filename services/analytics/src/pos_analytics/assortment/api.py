"""HTTP endpoints of the assortment analysis of the caller's own business (F5-11 and F5-03, ADR 0116).

The tenant comes from the core's answer about the owner token, never from the request. The data comes from
`ANALYTICS_SOURCE` (the core's PostgreSQL, a dbt warehouse or a register database, ADR 0119), else from the register
database named by `ANALYTICS_REGISTER_DB`.
"""

import os
from collections.abc import Callable
from datetime import date
from typing import Annotated, Final, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, status

from pos_analytics.forecast.series import TenantMismatchError
from pos_analytics.forecast.source_factory import open_source
from pos_analytics.forecast.sources import SourceError
from pos_analytics.owner_auth import CallerCheck, require_owner

from .abc import AbcConfig, build_abc_report
from .inputs import InventorySource
from .output import frame_rows
from .slow_movers import DEFAULT_WINDOWS, SlowMoverConfig, build_slow_mover_report

SOURCE_VARIABLE: Final = "ANALYTICS_SOURCE"
REGISTER_DB_VARIABLE: Final = "ANALYTICS_REGISTER_DB"
MAX_ROWS: Final = 5000

router = APIRouter()


def get_inventory_source() -> InventorySource:
    """Build the source from `ANALYTICS_SOURCE`, else from `ANALYTICS_REGISTER_DB`.

    Returns:
        A read-only source; a `postgres://` source reads its password from `ANALYTICS_DB_PASSWORD`.

    Raises:
        HTTPException: 503 when neither is set or the source is malformed, so the endpoints fail closed.
    """
    spec = os.environ.get(SOURCE_VARIABLE, "").strip() or os.environ.get(REGISTER_DB_VARIABLE, "").strip()
    if not spec:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, detail="assortment_not_configured")
    try:
        return open_source(spec)
    except SourceError as error:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, detail="assortment_not_configured") from error


@router.get("/abc-classification")
def read_abc_classification(
    caller: Annotated[CallerCheck, Depends(require_owner)],
    source: Annotated[InventorySource, Depends(get_inventory_source)],
    metric: Literal["gross_profit", "revenue"] = "gross_profit",
    days: Annotated[int, Query(ge=7, le=730)] = 90,
    as_of: date | None = None,
) -> dict[str, object]:
    """Classify the caller's products by contribution (ABC) and variability (XYZ), with inventory turnover.

    Args:
        caller: Proof that the caller is an owner, with the tenant the core gave.
        source: Where the data lives.
        metric: `gross_profit` or `revenue`.
        days: Length of the window.
        as_of: Day of the run; today when omitted.

    Returns:
        The summary and one row per product.

    Raises:
        HTTPException: 404 when the business has no history, 503 when the source cannot be read.
    """
    config = AbcConfig(metric=metric, days=days)
    report = _run(lambda: build_abc_report(caller.tenant_id or "", source, as_of or date.today(), config))
    return {"summary": report.summary, "products": frame_rows(report.products, MAX_ROWS)}


@router.get("/slow-movers")
def read_slow_movers(
    caller: Annotated[CallerCheck, Depends(require_owner)],
    source: Annotated[InventorySource, Depends(get_inventory_source)],
    windows: Annotated[list[int] | None, Query()] = None,
    as_of: date | None = None,
) -> dict[str, object]:
    """List the caller's products with stock and no sale in the windows, the most money tied up first.

    Args:
        caller: Proof that the caller is an owner, with the tenant the core gave.
        source: Where the data lives.
        windows: Idle days, repeated (`?windows=60&windows=90`); 60, 90 and 180 when omitted.
        as_of: Day of the run; today when omitted.

    Returns:
        The summary and one row per slow mover, with its reason code and figures.

    Raises:
        HTTPException: 422 for windows that are not positive, 503 when the source cannot be read.
    """
    try:
        config = SlowMoverConfig(tuple(windows or DEFAULT_WINDOWS))
    except ValueError as error:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, detail="invalid_windows") from error
    report = _run(lambda: build_slow_mover_report(caller.tenant_id or "", source, as_of or date.today(), config))
    return {"summary": report.summary, "products": frame_rows(report.products, MAX_ROWS)}


def _run[T](analysis: Callable[[], T]) -> T:
    """Run an analysis and turn its failures into HTTP answers that reveal nothing of the data."""
    try:
        return analysis()
    except SourceError as error:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, detail="source_unavailable") from error
    except TenantMismatchError as error:
        raise HTTPException(status.HTTP_500_INTERNAL_SERVER_ERROR, detail="tenant_mismatch") from error
    except ValueError as error:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="no_history") from error
