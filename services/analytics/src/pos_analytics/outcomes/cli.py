"""Command line of the outcome of the suggestions: `pos-outcomes forecasts|combos|promotions ...` (ADR 0143)."""

import argparse
import json
import sys
from collections.abc import Sequence
from datetime import date
from pathlib import Path
from typing import Any

from pos_analytics.assortment.output import frame_rows
from pos_analytics.baskets.report import DEFAULT_MIN_MARGIN_BP, ComboConfig
from pos_analytics.baskets.rules import RuleConfig
from pos_analytics.forecast.series import TenantMismatchError
from pos_analytics.forecast.source_factory import open_source
from pos_analytics.forecast.sources import SourceError

from .combos import DEFAULT_FOLLOW_DAYS, measure_combo_outcomes
from .forecasts import score_published_forecasts
from .promotions import measure_promotions


def main(arguments: Sequence[str] | None = None) -> int:
    """Measure one kind of suggestion of one tenant and print the result as JSON.

    Args:
        arguments: The command line without the program name; `sys.argv[1:]` when omitted.

    Returns:
        0 on success, 2 when the input is wrong or nothing can be measured.
    """
    options = _parser().parse_args(arguments)
    as_of = options.as_of or date.today()
    try:
        body = _measure(options, as_of)
    except (SourceError, TenantMismatchError, FileNotFoundError, ValueError) as error:
        print(f"error: {error}", file=sys.stderr)
        return 2
    print(json.dumps(body, ensure_ascii=False, indent=2))
    return 0


def _measure(options: argparse.Namespace, as_of: date) -> dict[str, Any]:
    """Run the measurement the command names."""
    source = open_source(options.source)
    if options.command == "forecasts":
        report = score_published_forecasts(options.tenant, source, Path(options.artifacts), as_of)
        return {"summary": report.summary, "versions": report.versions, "products": frame_rows(report.products, options.limit)}
    if options.command == "combos":
        config = ComboConfig(
            RuleConfig(
                days=options.days, min_baskets_together=options.min_baskets,
                min_confidence=options.min_confidence, min_lift=options.min_lift,
            ),
            min_margin_bp=round(options.min_margin * 100),
        )
        combos = measure_combo_outcomes(options.tenant, source, options.suggested_on, as_of, config, options.follow_days)
        return {"summary": combos.summary, "pairs": frame_rows(combos.pairs, options.limit)}
    promotions = measure_promotions(options.tenant, source, as_of)
    return {"summary": promotions.summary, "rules": promotions.rules, "products": frame_rows(promotions.products, options.limit)}


def _parser() -> argparse.ArgumentParser:
    """Describe the commands and their options."""
    parser = argparse.ArgumentParser(prog="pos-outcomes", description="What each suggestion expected and what happened (ADR 0143).")
    commands = parser.add_subparsers(dest="command", required=True)
    forecasts = commands.add_parser("forecasts", help="score every published forecast on the weeks closed since")
    combos = commands.add_parser("combos", help="whether the combos suggested on a day kept selling together")
    promotions = commands.add_parser("promotions", help="uplift and margin of each promotion against the days before")
    for command in (forecasts, combos, promotions):
        command.add_argument("--tenant", required=True, help="tenant id; only its rows are read")
        command.add_argument("--source", required=True, help="pos.db copy, warehouse .duckdb, or postgres://user@host/db (password in ANALYTICS_DB_PASSWORD)")
        command.add_argument("--as-of", type=date.fromisoformat, help="day of the measurement, YYYY-MM-DD; today by default")
        command.add_argument("--limit", type=int, help="print only the first rows")
    forecasts.add_argument("--artifacts", required=True, help="artifact root of the forecast (ANALYTICS_FORECAST_DIR)")
    combos.add_argument("--suggested-on", required=True, type=date.fromisoformat, help="the day the combos were suggested")
    combos.add_argument("--follow-days", type=int, default=DEFAULT_FOLLOW_DAYS, help=f"days measured after it (default {DEFAULT_FOLLOW_DAYS})")
    combos.add_argument("--days", type=int, default=180, help="days of tickets of the suggestion (default 180)")
    combos.add_argument("--min-baskets", type=int, default=5, help="fewest tickets with both products (default 5)")
    combos.add_argument("--min-confidence", type=float, default=0.1, help="fewest confidence, 0 to 1 (default 0.1)")
    combos.add_argument("--min-lift", type=float, default=1.2, help="fewest lift, 1 or more (default 1.2)")
    combos.add_argument("--min-margin", type=float, default=DEFAULT_MIN_MARGIN_BP / 100, help="owner's minimum margin in %% (default 15)")
    return parser


if __name__ == "__main__":
    raise SystemExit(main())
