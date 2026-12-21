"""Command line of the assortment analysis: `pos-analytics abc ...` and `pos-analytics slow-movers ...` (ADR 0116)."""

import argparse
import json
import sys
from collections.abc import Sequence
from datetime import date

from pos_analytics.forecast.series import TenantMismatchError
from pos_analytics.forecast.source_factory import open_source
from pos_analytics.forecast.sources import SourceError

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
    except (SourceError, TenantMismatchError, ValueError) as error:
        print(f"error: {error}", file=sys.stderr)
        return 2
    body = {"summary": report.summary, "products": frame_rows(report.products, options.limit)}
    print(json.dumps(body, ensure_ascii=False, indent=2))
    return 0


def _parser() -> argparse.ArgumentParser:
    """Describe the commands and their options."""
    parser = argparse.ArgumentParser(prog="pos-analytics", description="Assortment analysis of one business (ADR 0116).")
    commands = parser.add_subparsers(dest="command", required=True)
    abc = commands.add_parser("abc", help="ABC by contribution, XYZ by variability, and inventory turnover")
    slow = commands.add_parser("slow-movers", help="products with stock and no sale in N days")
    for command in (abc, slow):
        command.add_argument("--tenant", required=True, help="tenant id; only its rows are read")
        command.add_argument("--source", required=True, help="pos.db copy, warehouse .duckdb, or postgres://user@host/db (password in ANALYTICS_DB_PASSWORD)")
        command.add_argument("--as-of", type=date.fromisoformat, help="day of the run, YYYY-MM-DD; today by default")
        command.add_argument("--limit", type=int, help="print only the first rows")
    abc.add_argument("--metric", choices=("gross_profit", "revenue"), default="gross_profit", help="what ranks products")
    abc.add_argument("--days", type=int, default=90, help="days of the window (default 90)")
    abc.add_argument("--a-share", type=float, default=80.0, help="cumulative %% of class A (default 80)")
    abc.add_argument("--b-share", type=float, default=15.0, help="%% of class B after A (default 15)")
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
