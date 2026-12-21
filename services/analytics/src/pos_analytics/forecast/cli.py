"""Command line of the forecast: `pos-forecast train --tenant <id> --source <source>` and `pos-forecast predict ...`."""

import argparse
import json
import os
import sys
from collections.abc import Sequence
from datetime import date
from pathlib import Path
from typing import Final

from .artifacts import InvalidTenantError
from .series import TenantMismatchError
from .source_factory import open_source
from .sources import SourceError
from .training import TrainingConfig, predict, train_tenant

ARTIFACTS_VARIABLE: Final = "ANALYTICS_FORECAST_DIR"


def main(arguments: Sequence[str] | None = None) -> int:
    """Run one command and print its result as JSON.

    Args:
        arguments: The command line without the program name; `sys.argv[1:]` when omitted.

    Returns:
        0 on success, 2 when the input is wrong.
    """
    options = _parser().parse_args(arguments)
    artifacts = options.artifacts or os.environ.get(ARTIFACTS_VARIABLE, "").strip()
    if not artifacts:
        print(f"error: pass --artifacts or set {ARTIFACTS_VARIABLE}", file=sys.stderr)
        return 2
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
    return parser


def _summary(metadata: dict[str, object]) -> dict[str, object]:
    """Keep what a person checks after a run: the window, the backtest and the choice per segment."""
    keys = ("tenant_id", "model_version", "git_sha", "training_window", "products", "insufficient_history", "backtest", "segments")
    return {key: metadata[key] for key in keys}


if __name__ == "__main__":
    raise SystemExit(main())
