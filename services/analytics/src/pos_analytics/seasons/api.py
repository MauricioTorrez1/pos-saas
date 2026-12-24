"""HTTP endpoint of the seasons of the caller's own business (F5-05, ADR 0139).

The tenant comes from the core's answer about the owner token, never from the request. The sales come from
`ANALYTICS_SOURCE` (the core's PostgreSQL, a dbt warehouse or a register database, ADR 0119), else from
`ANALYTICS_REGISTER_DB`.
"""

import os
from datetime import date
from typing import Annotated, Final

from fastapi import APIRouter, Depends, HTTPException, Query, status

from pos_analytics.assortment.output import frame_rows
from pos_analytics.forecast.series import TenantMismatchError
from pos_analytics.forecast.source_factory import open_source
from pos_analytics.forecast.sources import SalesSource, SourceError
from pos_analytics.owner_auth import CallerCheck, require_owner

from .detect import build_season_report

SOURCE_VARIABLE: Final = "ANALYTICS_SOURCE"
REGISTER_DB_VARIABLE: Final = "ANALYTICS_REGISTER_DB"
MAX_ROWS: Final = 5000

router = APIRouter()


def get_sales_source() -> SalesSource:
    """Build the source from `ANALYTICS_SOURCE`, else from `ANALYTICS_REGISTER_DB`.

    Returns:
        A read-only source; a `postgres://` source reads its password from `ANALYTICS_DB_PASSWORD`.

    Raises:
        HTTPException: 503 when neither is set or the source is malformed, so the endpoint fails closed.
    """
    spec = os.environ.get(SOURCE_VARIABLE, "").strip() or os.environ.get(REGISTER_DB_VARIABLE, "").strip()
    if not spec:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, detail="seasons_not_configured")
    try:
        return open_source(spec)
    except SourceError as error:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, detail="seasons_not_configured") from error


@router.get("/seasons")
def read_seasons(
    caller: Annotated[CallerCheck, Depends(require_owner)],
    source: Annotated[SalesSource, Depends(get_sales_source)],
    limit: Annotated[int, Query(ge=1, le=MAX_ROWS)] = MAX_ROWS,
    as_of: date | None = None,
) -> dict[str, object]:
    """Tell which products of the caller's business have a yearly season and when the next one starts.

    With fewer than two whole years of sales, `summary.annual_status` is `insufficient_history` and no product is
    called seasonal: the answer says how many weeks are missing instead of guessing.

    Args:
        caller: Proof that the caller is an owner, with the tenant the core gave.
        source: Where the sales live.
        limit: Most product rows to return, seasonal ones first.
        as_of: Day of the report; today when omitted.

    Returns:
        The summary (history, busy days, yearly pattern of the business) and one row per product.

    Raises:
        HTTPException: 404 when the business has no sales, 503 when the source cannot be read.
    """
    tenant_id = caller.tenant_id or ""
    try:
        report = build_season_report(tenant_id, source, as_of or date.today())
    except SourceError as error:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, detail="source_unavailable") from error
    except TenantMismatchError as error:
        raise HTTPException(status.HTTP_500_INTERNAL_SERVER_ERROR, detail="tenant_mismatch") from error
    except ValueError as error:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="no_history") from error
    return {"summary": report.summary, "products": frame_rows(report.products, limit)}
