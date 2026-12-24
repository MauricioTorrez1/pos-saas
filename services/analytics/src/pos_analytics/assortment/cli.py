"""Command line of the analysis: `pos-analytics abc|slow-movers ...` (ADR 0116), `combos` (ADR 0134), `seasons` (ADR 0139)
and `extract` (ADR 0123)."""

import argparse
import json
import sys
from collections.abc import Sequence
from datetime import date
from pathlib import Path

from pos_analytics.baskets.report import DEFAULT_MIN_MARGIN_BP, ComboConfig, build_combo_report
from pos_analytics.baskets.rules import RuleConfig
from pos_analytics.explanations.explainer import build_explainer
from pos_analytics.explanations.names import NameSource, NoNames, RegisterProductNames
from pos_analytics.explanations.rows import DEFAULT_EXPLAIN_LIMIT, explain_abc, explain_slow_movers
from pos_analytics.forecast.series import TenantMismatchError
from pos_analytics.forecast.source_factory import open_source
from pos_analytics.forecast.postgres_source import conninfo_from_url
from pos_analytics.forecast.sources import SourceError
from pos_analytics.seasons.detect import build_season_report
from pos_analytics.warehouse.extract import extract_tenants

from .abc import AbcConfig, build_abc_report
from .output import frame_rows
from .slow_movers import DEFAULT_WINDOWS, SlowMoverConfig, build_slow_mover_report


def main(arguments: Sequence[str] | None = None) -> int:
    """Run one analysis of one tenant and print the summary and its rows as JSON.

    Args:
        arguments: The command line without the program name; `sys.argv[1:]` when omitted.

    Returns:
        0 on success, 2 when the input is wrong.
    """
    options = _parser().parse_args(arguments)
    if options.command == "extract":
        return _extract(options)
    if options.command == "combos":
        return _combos(options)
    if options.command == "seasons":
        return _seasons(options)
    as_of = options.as_of or date.today()
    try:
        source = open_source(options.source)
        if options.command == "abc":
            config = AbcConfig(
                metric=options.metric, days=options.days, a_share_bp=_basis_points(options.a_share),
                b_share_bp=_basis_points(options.a_share + options.b_share),
            )
            report = build_abc_report(options.tenant, source, as_of, config)
        else:
            report = build_slow_mover_report(options.tenant, source, as_of, SlowMoverConfig(tuple(options.windows)))
        rows = frame_rows(report.products, options.limit)
        if options.explain:
            _explain(options, report.summary, rows)
    except (SourceError, TenantMismatchError, ValueError) as error:
        print(f"error: {error}", file=sys.stderr)
        return 2
    body = {"summary": report.summary, "products": rows}
    print(json.dumps(body, ensure_ascii=False, indent=2))
    return 0


def _extract(options: argparse.Namespace) -> int:
    """Load the core's tables of the named businesses into the dbt warehouse and print what was loaded."""
    try:
        summaries = extract_tenants(conninfo_from_url(options.source), Path(options.warehouse), options.tenant)
    except SourceError as error:
        print(f"error: {error}", file=sys.stderr)
        return 2
    body = [
        {"tenant_id": item.tenant_id, "extracted_at": item.extracted_at.isoformat(), "rows": item.rows}
        for item in summaries
    ]
    print(json.dumps(body, ensure_ascii=False, indent=2))
    return 0


def _combos(options: argparse.Namespace) -> int:
    """Propose combos of one tenant and print the summary and the combos as JSON."""
    try:
        config = ComboConfig(
            RuleConfig(
                days=options.days, min_baskets_together=options.min_baskets,
                min_confidence=options.min_confidence, min_lift=options.min_lift,
            ),
            min_margin_bp=_basis_points(options.min_margin),
            include_unknown_cost=options.include_unknown_cost,
        )
        report = build_combo_report(options.tenant, open_source(options.source), options.as_of or date.today(), config)
    except (SourceError, TenantMismatchError, ValueError) as error:
        print(f"error: {error}", file=sys.stderr)
        return 2
    body = {"summary": report.summary, "combos": frame_rows(report.combos, options.limit)}
    print(json.dumps(body, ensure_ascii=False, indent=2))
    return 0


def _seasons(options: argparse.Namespace) -> int:
    """Find the seasonal products of one tenant and print the summary and the products as JSON."""
    try:
        report = build_season_report(options.tenant, open_source(options.source), options.as_of or date.today())
    except (SourceError, TenantMismatchError, ValueError) as error:
        print(f"error: {error}", file=sys.stderr)
        return 2
    body = {"summary": report.summary, "products": frame_rows(report.products, options.limit)}
    print(json.dumps(body, ensure_ascii=False, indent=2))
    return 0


def _name_source(spec: str) -> NameSource:
    """Read product names from a register database; other sources carry no names yet, so none are known."""
    if "://" in spec or spec.endswith(".duckdb"):
        return NoNames()
    return RegisterProductNames(Path(spec))


def _explain(options: argparse.Namespace, summary: dict[str, object], rows: list[dict[str, object]]) -> None:
    """Add an explanation to the first rows, with Claude when `ANTHROPIC_API_KEY` is set (ADR 0120)."""
    explainer = build_explainer()
    names = _name_source(options.source)
    if options.command == "abc":
        explain_abc(options.tenant, rows, summary, names, explainer, options.explain_limit)
    else:
        explain_slow_movers(options.tenant, rows, names, explainer, options.explain_limit)


def _parser() -> argparse.ArgumentParser:
    """Describe the commands and their options."""
    parser = argparse.ArgumentParser(prog="pos-analytics", description="Assortment analysis (ADR 0116) and the warehouse (ADR 0123).")
    commands = parser.add_subparsers(dest="command", required=True)
    extract = commands.add_parser("extract", help="load the core's tables of some businesses into the dbt warehouse")
    extract.add_argument("--tenant", action="append", required=True, help="tenant id to load; repeat it for several")
    extract.add_argument("--source", required=True, help="postgres://pos_analytics@host:port/db (password in ANALYTICS_DB_PASSWORD)")
    extract.add_argument("--warehouse", required=True, help="the DuckDB file dbt builds, e.g. warehouse.duckdb")
    abc = commands.add_parser("abc", help="ABC by contribution, XYZ by variability, and inventory turnover")
    slow = commands.add_parser("slow-movers", help="products with stock and no sale in N days")
    combos = commands.add_parser("combos", help="pairs bought together, none below the minimum margin")
    seasons = commands.add_parser("seasons", help="seasonal products and their next season; says when history is short")
    for command in (abc, slow, combos, seasons):
        command.add_argument("--tenant", required=True, help="tenant id; only its rows are read")
        command.add_argument("--source", required=True, help="pos.db copy, warehouse .duckdb, or postgres://user@host/db (password in ANALYTICS_DB_PASSWORD)")
        command.add_argument("--as-of", type=date.fromisoformat, help="day of the run, YYYY-MM-DD; today by default")
        command.add_argument("--limit", type=int, help="print only the first rows")
    for command in (abc, slow):
        command.add_argument(
            "--explain", action="store_true", help="explain the first rows in Spanish (Claude with ANTHROPIC_API_KEY, else templates)"
        )
        command.add_argument(
            "--explain-limit", type=int, default=DEFAULT_EXPLAIN_LIMIT, help=f"rows to explain (default {DEFAULT_EXPLAIN_LIMIT}, at most 50)"
        )
    abc.add_argument("--metric", choices=("gross_profit", "revenue"), default="gross_profit", help="what ranks products")
    abc.add_argument("--days", type=int, default=90, help="days of the window (default 90)")
    abc.add_argument("--a-share", type=float, default=80.0, help="cumulative %% of class A (default 80)")
    abc.add_argument("--b-share", type=float, default=15.0, help="%% of class B after A (default 15)")
    combos.add_argument("--days", type=int, default=180, help="days of tickets to read (default 180)")
    combos.add_argument("--min-baskets", type=int, default=5, help="fewest tickets with both products (default 5)")
    combos.add_argument("--min-confidence", type=float, default=0.1, help="fewest confidence, 0 to 1 (default 0.1)")
    combos.add_argument("--min-lift", type=float, default=1.2, help="fewest lift, 1 or more (default 1.2)")
    combos.add_argument(
        "--min-margin", type=float, default=DEFAULT_MIN_MARGIN_BP / 100, help="owner's minimum margin in %% (default 15)"
    )
    combos.add_argument(
        "--include-unknown-cost", action="store_true", help="also list, flagged, combos with a product of unknown cost"
    )
    slow.add_argument("--windows", type=_windows, default=list(DEFAULT_WINDOWS), help="idle days, e.g. 60,90,180")
    return parser


def _basis_points(percent: float) -> int:
    """Turn a percentage typed by a person into basis points."""
    return round(percent * 100)


def _windows(text: str) -> list[int]:
    """Read a comma-separated list of days."""
    try:
        return [int(part) for part in text.split(",") if part.strip()]
    except ValueError as error:
        raise argparse.ArgumentTypeError("windows are whole days separated by commas") from error


if __name__ == "__main__":
    raise SystemExit(main())
