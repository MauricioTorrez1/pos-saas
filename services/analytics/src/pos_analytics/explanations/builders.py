"""Turn the rows the analyses already print into suggestions, keeping only figures that are in the row.

The rows are the JSON rows of `GET /slow-movers` (F5-03), `GET /abc-classification` (F5-11) and `GET /demand-forecast`
(F5-10). Nothing here computes a new figure: it only writes the ones the analysis gave in Spanish.
"""

from collections.abc import Mapping
from typing import Any

from .suggestion import (
    ReasonCode,
    Suggestion,
    clean_name,
    decimal_text,
    long_date,
    money,
    percent,
    quantity,
    unit_cost,
)

_METRIC_NAMES = {"gross_profit": "utilidad bruta", "revenue": "venta"}


def slow_mover_suggestion(tenant_id: str, row: Mapping[str, Any], name: str | None) -> Suggestion:
    """Build the suggestion of one slow mover.

    Args:
        tenant_id: The business.
        row: A row of the slow-mover report, with `reason_code`, `stock_milli`, `window_days` and the rest.
        name: The product's name, or None when it is unknown.

    Returns:
        A suggestion that also asks for a social-media post, because a slow mover is a promotion candidate.
    """
    unit = str(row["unit"])
    facts: dict[str, str] = {
        "stock": quantity(int(row["stock_milli"]), unit),
        "window_days": str(row["window_days"]),
        "days_known": str(row["days_known"]),
    }
    if row.get("unit_cost_e6") is not None:
        facts["unit_cost"] = unit_cost(int(row["unit_cost_e6"]))
    if row.get("tied_up_cents") is not None:
        facts["tied_up"] = money(int(row["tied_up_cents"]))
    if row.get("last_sale_day"):
        facts["last_sale"] = long_date(str(row["last_sale_day"]))
        facts["days_since_last_sale"] = str(row["days_since_last_sale"])
    reason: ReasonCode = "never_sold" if row["reason_code"] == "never_sold" else "no_sale_in_window"
    return Suggestion(
        tenant_id=tenant_id, kind="slow_mover", reason_code=reason, product_name=clean_name(name), facts=facts,
        wants_post=True,
    )


def abc_suggestion(tenant_id: str, row: Mapping[str, Any], summary: Mapping[str, Any], name: str | None) -> Suggestion:
    """Build the suggestion of one product of the ABC classification.

    Args:
        tenant_id: The business.
        row: A row of the ABC report.
        summary: The report's summary, for the metric and the length of the window.
        name: The product's name, or None when it is unknown.

    Returns:
        A suggestion whose reason is its class, or `abc_missing_cost` when it has no class for lack of a cost.
    """
    unit = str(row["unit"])
    facts: dict[str, str] = {
        "window_days": str(summary["window"]["days"]),
        "metric": _METRIC_NAMES.get(str(summary["metric"]), str(summary["metric"])),
        "revenue": money(int(row["revenue_cents"])),
        "sold": quantity(int(row["sold_milli"]), unit),
        "stock": quantity(int(row["stock_milli"]), unit),
    }
    if row.get("abc_class"):
        facts["abc_class"] = str(row["abc_class"])
        facts["share"] = percent(float(row["metric_share_pct"]))
    if row.get("gross_profit_cents") is not None:
        facts["gross_profit"] = money(int(row["gross_profit_cents"]))
    if row.get("xyz_class"):
        facts["xyz_class"] = str(row["xyz_class"])
    if row.get("turnover") is not None:
        facts["turnover"] = decimal_text(float(row["turnover"]), 2)
    if row.get("days_of_inventory") is not None:
        facts["days_of_inventory"] = decimal_text(float(row["days_of_inventory"]), 0)
    return Suggestion(
        tenant_id=tenant_id, kind="abc", reason_code=_abc_reason(row.get("abc_class")), product_name=clean_name(name),
        facts=facts,
    )


def forecast_suggestion(tenant_id: str, product: Mapping[str, Any], name: str | None) -> Suggestion:
    """Build the suggestion of one product of the demand forecast, about its first forecast week.

    Args:
        tenant_id: The business.
        product: A product of the published forecast, with `unit` and `weeks`.
        name: The product's name, or None when it is unknown.

    Returns:
        A suggestion with the expected quantity and, when the backtest measured it, its usual range.
    """
    unit = str(product["unit"])
    week = product["weeks"][0]
    facts: dict[str, str] = {
        "week_start": long_date(str(week["week_start"])),
        "expected": quantity(int(week["quantity_milli"]), unit),
    }
    has_range = week.get("low_milli") is not None and week.get("high_milli") is not None
    if has_range:
        facts["low"] = quantity(int(week["low_milli"]), unit)
        facts["high"] = quantity(int(week["high_milli"]), unit)
    reason: ReasonCode
    if int(week["quantity_milli"]) == 0:
        reason = "forecast_no_demand"
    else:
        reason = "forecast_range" if has_range else "forecast_point"
    return Suggestion(
        tenant_id=tenant_id, kind="forecast", reason_code=reason, product_name=clean_name(name), facts=facts,
    )


def _abc_reason(abc_class: object) -> ReasonCode:
    """Map an ABC class to its reason code; no class means the product has no cost."""
    return {"A": "abc_a", "B": "abc_b", "C": "abc_c"}.get(str(abc_class), "abc_missing_cost")  # type: ignore[return-value]
