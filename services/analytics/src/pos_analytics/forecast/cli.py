"""Command line of the forecast: `pos-forecast train|predict --tenant <id> --source <source>` and `pos-forecast retrain`.

`retrain` first runs the evaluation gate (ADR 0139): when the code scores worse on the fixed evaluation set than the
last accepted run, no business is trained and each keeps its published model.
"""

import argparse
import json
import os
import sys
from collections.abc import Sequence
from datetime import date
from pathlib import Path
from typing import Final

from .artifacts import InvalidTenantError
from .retrain import FAILED, parse_tenants, retrain_all
from .series import TenantMismatchError
from .source_factory import open_source
from .sources import SourceError
from .training import TrainingConfig, predict, train_tenant

ARTIFACTS_VARIABLE: Final = "ANALYTICS_FORECAST_DIR"
TENANTS_VARIABLE: Final = "RETRAIN_TENANTS"
SOURCE_VARIABLE: Final = "ANALYTICS_SOURCE"


def main(arguments: Sequence[str] | None = None) -> int:
    """Run one command and print its result as JSON.

    Args:
        arguments: The command line without the program name; `sys.argv[1:]` when omitted.

    Returns:
        0 on success, 1 when `retrain` could not train some business, 2 when the input is wrong.
    """
    options = _parser().parse_args(arguments)
    artifacts = options.artifacts or os.environ.get(ARTIFACTS_VARIABLE, "").strip()
    if not artifacts:
        print(f"error: pass --artifacts or set {ARTIFACTS_VARIABLE}", file=sys.stderr)
        return 2
    if options.command == "retrain":
        return _retrain(options, Path(artifacts))
    try:
        source = open_source(options.source)
        if options.command == "train":
            config = TrainingConfig(horizon=options.horizon)
            result = train_tenant(options.tenant, source, Path(artifacts), config, as_of=options.as_of)
            print(json.dumps(_summary(result.metadata), ensure_ascii=False, indent=2))
        else:
            print(json.dumps(predict(options.tenant, source, Path(artifacts), as_of=options.as_of), ensure_ascii=False, indent=2))
    except (SourceError, InvalidTenantError, TenantMismatchError, FileNotFoundError, ValueError) as error:
        print(f"error: {error}", file=sys.stderr)
        return 2
    return 0


def _retrain(options: argparse.Namespace, artifacts: Path) -> int:
    """Train every business of the configuration, one summary line each (ADR 0124)."""
    tenants = parse_tenants(options.tenants or os.environ.get(TENANTS_VARIABLE, ""))
    source_spec = options.source or os.environ.get(SOURCE_VARIABLE, "").strip()
    if not tenants or not source_spec:
        print(f"error: pass --tenants and --source, or set {TENANTS_VARIABLE} and {SOURCE_VARIABLE}", file=sys.stderr)
        return 2
    try:
        source = open_source(source_spec)
    except SourceError as error:
        print(f"error: {error}", file=sys.stderr)
        return 2
    # Imported here: the evaluation trains with this package, so importing it at the top would be circular.
    from pos_analytics.evaluation.retraining import check_before_retraining

    if not options.skip_evaluation and not check_before_retraining(artifacts).result.passed:
        return 1
    runs = retrain_all(tenants, source, artifacts, TrainingConfig(horizon=options.horizon), as_of=options.as_of)
    return 1 if any(run.status == FAILED for run in runs) else 0


def _parser() -> argparse.ArgumentParser:
    """Describe the commands and their options."""
    parser = argparse.ArgumentParser(prog="pos-forecast", description="Demand forecast of one business (ADR 0114).")
    commands = parser.add_subparsers(dest="command", required=True)
    for name, help_text in (("train", "train, gate and publish a model"), ("predict", "forecast with the published model")):
        command = commands.add_parser(name, help=help_text)
        command.add_argument("--tenant", required=True, help="tenant id; only its sales are read")
        command.add_argument("--source", required=True, help="pos.db copy, warehouse .duckdb, or postgres://user@host/db (password in ANALYTICS_DB_PASSWORD)")
        command.add_argument("--artifacts", help=f"artifact root; defaults to ${ARTIFACTS_VARIABLE}")
        command.add_argument("--as-of", type=date.fromisoformat, help="day of the run, YYYY-MM-DD")
        if name == "train":
            command.add_argument("--horizon", type=int, default=4, help="weeks to forecast (default 4)")
    retrain = commands.add_parser("retrain", help="train every business of the configuration, one log line each")
    retrain.add_argument("--tenants", help=f"tenant ids separated by commas; defaults to ${TENANTS_VARIABLE}")
    retrain.add_argument("--source", help=f"postgres://pos_analytics@host/db (password in ANALYTICS_DB_PASSWORD); defaults to ${SOURCE_VARIABLE}")
    retrain.add_argument("--artifacts", help=f"artifact root; defaults to ${ARTIFACTS_VARIABLE}")
    retrain.add_argument("--as-of", type=date.fromisoformat, help="day of the run, YYYY-MM-DD")
    retrain.add_argument("--horizon", type=int, default=4, help="weeks to forecast (default 4)")
    retrain.add_argument("--skip-evaluation", action="store_true",
                         help="train without the evaluation gate; only to recover by hand, never in the scheduled job")
    return parser


def _summary(metadata: dict[str, object]) -> dict[str, object]:
    """Keep what a person checks after a run: the window, the backtest and the choice per segment."""
    keys = ("tenant_id", "model_version", "git_sha", "training_window", "products", "insufficient_history", "backtest", "segments")
    return {key: metadata[key] for key in keys}


if __name__ == "__main__":
    raise SystemExit(main())
