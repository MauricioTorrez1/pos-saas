"""HTTP endpoints of the assortment analysis of the caller's own business (F5-11 and F5-03, ADR 0116).

The tenant comes from the core's answer about the owner token, never from the request. The data comes from
`ANALYTICS_SOURCE` (the core's PostgreSQL, a dbt warehouse or a register database, ADR 0119), else from the register
database named by `ANALYTICS_REGISTER_DB`.
"""

import os
from collections.abc import Callable
from datetime import date
from pathlib import Path
from typing import Annotated, Final, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, status

from pos_analytics.explanations.explainer import Explainer, default_explainer
from pos_analytics.explanations.names import NameSource, NoNames, RegisterProductNames
from pos_analytics.explanations.rows import DEFAULT_EXPLAIN_LIMIT, MAX_EXPLAIN_LIMIT, explain_abc, explain_slow_movers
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


def get_name_source() -> NameSource:
    """Read product names from the same database as the analyses, or know none when it is not set."""
    path = os.environ.get(SOURCE_VARIABLE, "").strip() or os.environ.get(REGISTER_DB_VARIABLE, "").strip()
    if not path or "://" in path or path.endswith(".duckdb"):
        return NoNames()
    return RegisterProductNames(Path(path))


def get_explainer() -> Explainer:
    """The explainer of this process (F5-07, ADR 0120); tests replace it."""
    return default_explainer()


ExplainFlag = Annotated[bool, Query(description="add an explanation in Spanish to the first rows (ADR 0120)")]
ExplainLimit = Annotated[int, Query(ge=1, le=MAX_EXPLAIN_LIMIT)]


@router.get("/abc-classification")
def read_abc_classification(
    caller: Annotated[CallerCheck, Depends(require_owner)],
    source: Annotated[InventorySource, Depends(get_inventory_source)],
    names: Annotated[NameSource, Depends(get_name_source)],
    explainer: Annotated[Explainer, Depends(get_explainer)],
    metric: Literal["gross_profit", "revenue"] = "gross_profit",
    days: Annotated[int, Query(ge=7, le=730)] = 90,
    as_of: date | None = None,
    explain: ExplainFlag = False,
    explain_limit: ExplainLimit = DEFAULT_EXPLAIN_LIMIT,
) -> dict[str, object]:
    """Classify the caller's products by contribution (ABC) and variability (XYZ), with inventory turnover.

    Args:
        caller: Proof that the caller is an owner, with the tenant the core gave.
        source: Where the data lives.
        names: Where the product names come from, for the explanations.
        explainer: Writes the explanations.
        metric: `gross_profit` or `revenue`.
        days: Length of the window.
        as_of: Day of the run; today when omitted.
        explain: Add `explanation` to the first rows.
        explain_limit: How many rows to explain, up to 50.

    Returns:
        The summary and one row per product.

    Raises:
        HTTPException: 404 when the business has no history, 503 when the source cannot be read.
    """
    config = AbcConfig(metric=metric, days=days)
    tenant_id = caller.tenant_id or ""
    report = _run(lambda: build_abc_report(tenant_id, source, as_of or date.today(), config))
    rows = frame_rows(report.products, MAX_ROWS)
    if explain:
        _run(lambda: explain_abc(tenant_id, rows, report.summary, names, explainer, explain_limit))
    return {"summary": report.summary, "products": rows}


@router.get("/slow-movers")
def read_slow_movers(
    caller: Annotated[CallerCheck, Depends(require_owner)],
    source: Annotated[InventorySource, Depends(get_inventory_source)],
    names: Annotated[NameSource, Depends(get_name_source)],
    explainer: Annotated[Explainer, Depends(get_explainer)],
    windows: Annotated[list[int] | None, Query()] = None,
    as_of: date | None = None,
    explain: ExplainFlag = False,
    explain_limit: ExplainLimit = DEFAULT_EXPLAIN_LIMIT,
) -> dict[str, object]:
    """List the caller's products with stock and no sale in the windows, the most money tied up first.

    Args:
        caller: Proof that the caller is an owner, with the tenant the core gave.
        source: Where the data lives.
        names: Where the product names come from, for the explanations.
        explainer: Writes the explanations.
        windows: Idle days, repeated (`?windows=60&windows=90`); 60, 90 and 180 when omitted.
        as_of: Day of the run; today when omitted.
        explain: Add `explanation` and a social-media `post` to the first rows.
        explain_limit: How many rows to explain, up to 50.

    Returns:
        The summary and one row per slow mover, with its reason code and figures.

    Raises:
        HTTPException: 422 for windows that are not positive, 503 when the source cannot be read.
    """
    try:
        config = SlowMoverConfig(tuple(windows or DEFAULT_WINDOWS))
    except ValueError as error:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, detail="invalid_windows") from error
    tenant_id = caller.tenant_id or ""
    report = _run(lambda: build_slow_mover_report(tenant_id, source, as_of or date.today(), config))
    rows = frame_rows(report.products, MAX_ROWS)
    if explain:
        _run(lambda: explain_slow_movers(tenant_id, rows, names, explainer, explain_limit))
    return {"summary": report.summary, "products": rows}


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
