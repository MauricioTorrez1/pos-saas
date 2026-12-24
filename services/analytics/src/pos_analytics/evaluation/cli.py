"""Command line of the evaluation: `pos-evaluate` scores the code on the fixed set and fails if quality regressed."""

import argparse
import json
from collections.abc import Sequence
from pathlib import Path

from .gate import REFERENCE_FILE, compare, read_reference
from .score import evaluate


def main(arguments: Sequence[str] | None = None) -> int:
    """Score the evaluation set and compare it with the reference.

    Args:
        arguments: The command line without the program name; `sys.argv[1:]` when omitted.

    Returns:
        0 when nothing regressed (or the reference was written), 1 when some metric regressed.
    """
    options = _parser().parse_args(arguments)
    report = evaluate()
    if options.write_reference:
        content = {"eval_set": report.as_document()["eval_set"], "metrics": report.metrics}
        with options.reference.open("w", encoding="utf-8", newline="\n") as file:
            file.write(json.dumps(content, indent=2, sort_keys=True) + "\n")
        print(json.dumps({"written": str(options.reference), "metrics": report.metrics}, indent=2))
        return 0
    result = compare(report.metrics, read_reference(options.reference))
    document = {"passed": result.passed, "reasons": list(result.reasons), **report.as_document()}
    print(json.dumps(document, ensure_ascii=False, indent=2))
    return 0 if result.passed else 1


def _parser() -> argparse.ArgumentParser:
    """Describe the options."""
    parser = argparse.ArgumentParser(prog="pos-evaluate", description="Score the suggestions on the evaluation set (ADR 0139).")
    parser.add_argument("--reference", type=Path, default=REFERENCE_FILE, help="reference report to compare with")
    parser.add_argument("--write-reference", action="store_true",
                        help="write the current scores as the new reference; commit it with the change that moved them")
    return parser


if __name__ == "__main__":
    raise SystemExit(main())
