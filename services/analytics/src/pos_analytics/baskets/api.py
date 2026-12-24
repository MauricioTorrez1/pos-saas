"""HTTP endpoint of the combos of the caller's own business (F5-04 and F5-06, ADR 0134).

The tenant comes from the core's answer about the owner token, never from the request. The tickets come from
`ANALYTICS_SOURCE` (the core's PostgreSQL or a register database, ADR 0119), else from `ANALYTICS_REGISTER_DB`.
"""

import os
from collections.abc import Callable
from datetime import date
from typing import Annotated, Final

from fastapi import APIRouter, Depends, HTTPException, Query, status

from pos_analytics.assortment.output import frame_rows
from pos_analytics.forecast.series import TenantMismatchError
from pos_analytics.forecast.source_factory import open_source
from pos_analytics.forecast.sources import SourceError
from pos_analytics.owner_auth import CallerCheck, require_owner

from .margin import MAX_MIN_MARGIN_BP
from .report import DEFAULT_MIN_MARGIN_BP, BasketSource, ComboConfig, build_combo_report
from .rules import MAX_DAYS, RuleConfig

SOURCE_VARIABLE: Final = "ANALYTICS_SOURCE"
REGISTER_DB_VARIABLE: Final = "ANALYTICS_REGISTER_DB"
MAX_ROWS: Final = 500

router = APIRouter()


def get_basket_source() -> BasketSource:
    """Build the source from `ANALYTICS_SOURCE`, else from `ANALYTICS_REGISTER_DB`.

    Returns:
        A read-only source; a `postgres://` source reads its password from `ANALYTICS_DB_PASSWORD`.

    Raises:
        HTTPException: 503 when neither is set or the source is malformed, so the endpoint fails closed.
    """
    spec = os.environ.get(SOURCE_VARIABLE, "").strip() or os.environ.get(REGISTER_DB_VARIABLE, "").strip()
    if not spec:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, detail="combos_not_configured")
    try:
        return open_source(spec)
    except SourceError as error:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, detail="combos_not_configured") from error


@router.get("/combos")
def read_combos(
    caller: Annotated[CallerCheck, Depends(require_owner)],
    source: Annotated[BasketSource, Depends(get_basket_source)],
    days: Annotated[int, Query(ge=7, le=MAX_DAYS)] = 180,
    min_baskets: Annotated[int, Query(ge=2, le=10_000)] = 5,
    min_confidence: Annotated[float, Query(ge=0.0, le=1.0)] = 0.1,
    min_lift: Annotated[float, Query(ge=1.0, le=1_000.0)] = 1.2,
    min_margin_bp: Annotated[int, Query(ge=0, le=MAX_MIN_MARGIN_BP)] = DEFAULT_MIN_MARGIN_BP,
    include_unknown_cost: bool = False,
    as_of: date | None = None,
) -> dict[str, object]:
    """Propose combos of products the caller's customers buy together, none of them below the minimum margin.

    Args:
        caller: Proof that the caller is an owner, with the tenant the core gave.
        source: Where the tickets live.
        days: Length of the window of tickets.
        min_baskets: Fewest tickets that must hold both products.
        min_confidence: Fewest share of the tickets of either product that also holds the other.
        min_lift: Fewest times above chance the pair must appear.
        min_margin_bp: The owner's minimum margin in basis points (1500 is 15 %).
        include_unknown_cost: Also list, with `margin_status` `unknown_cost`, the combos whose cost is unknown.
        as_of: First day after the window; today when omitted.

    Returns:
        The summary and one row per combo.

    Raises:
        HTTPException: 404 when the business has no ticket in the window, 503 when the source cannot be read.
    """
    config = ComboConfig(
        RuleConfig(days=days, min_baskets_together=min_baskets, min_confidence=min_confidence, min_lift=min_lift),
        min_margin_bp=min_margin_bp,
        include_unknown_cost=include_unknown_cost,
    )
    tenant_id = caller.tenant_id or ""
    report = _run(lambda: build_combo_report(tenant_id, source, as_of or date.today(), config))
    return {"summary": report.summary, "combos": frame_rows(report.combos, MAX_ROWS)}


def _run[T](analysis: Callable[[], T]) -> T:
    """Run the analysis and turn its failures into HTTP answers that reveal nothing of the data."""
    try:
        return analysis()
    except SourceError as error:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, detail="source_unavailable") from error
    except TenantMismatchError as error:
        raise HTTPException(status.HTTP_500_INTERNAL_SERVER_ERROR, detail="tenant_mismatch") from error
    except ValueError as error:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="no_history") from error
