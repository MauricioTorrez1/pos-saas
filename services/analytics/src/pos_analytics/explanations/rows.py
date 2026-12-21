"""Add an explanation to the first rows of an analysis, as the endpoints and the command line print them."""

from collections.abc import Callable, Mapping
from typing import Any, Final

from .builders import abc_suggestion, slow_mover_suggestion
from .explainer import Explainer
from .names import NameSource
from .suggestion import Suggestion

DEFAULT_EXPLAIN_LIMIT: Final = 20
MAX_EXPLAIN_LIMIT: Final = 50

type RowBuilder = Callable[[Mapping[str, Any], str | None], Suggestion]


def explain_slow_movers(
    tenant_id: str, rows: list[dict[str, Any]], names: NameSource, explainer: Explainer, limit: int
) -> None:
    """Add `explanation` to the first slow movers, the ones with the most money tied up.

    Args:
        tenant_id: The business.
        rows: The JSON rows of the slow-mover report; they are changed in place.
        names: Where the product names come from.
        explainer: The explainer.
        limit: How many rows to explain.
    """
    _explain(tenant_id, rows, names, explainer, limit, lambda row, name: slow_mover_suggestion(tenant_id, row, name))


def explain_abc(
    tenant_id: str,
    rows: list[dict[str, Any]],
    summary: Mapping[str, Any],
    names: NameSource,
    explainer: Explainer,
    limit: int,
) -> None:
    """Add `explanation` to the first products of the ABC classification, ranked by the metric.

    Args:
        tenant_id: The business.
        rows: The JSON rows of the ABC report; they are changed in place.
        summary: The report's summary.
        names: Where the product names come from.
        explainer: The explainer.
        limit: How many rows to explain.
    """
    _explain(tenant_id, rows, names, explainer, limit, lambda row, name: abc_suggestion(tenant_id, row, summary, name))


def _explain(
    tenant_id: str,
    rows: list[dict[str, Any]],
    names: NameSource,
    explainer: Explainer,
    limit: int,
    build: RowBuilder,
) -> None:
    chosen = rows[: max(0, min(limit, MAX_EXPLAIN_LIMIT))]
    known = names.names(tenant_id, [str(row["product_id"]) for row in chosen])
    suggestions = [build(row, known.get(str(row["product_id"]))) for row in chosen]
    for row, explanation in zip(chosen, explainer.explain_many(suggestions), strict=True):
        row["explanation"] = explanation.model_dump()
