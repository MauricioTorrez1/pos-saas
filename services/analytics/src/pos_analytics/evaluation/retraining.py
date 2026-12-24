"""The evaluation gate of the weekly retraining (F5-15 on top of F5-18, ADRs 0124 and 0139).

Before any business is trained, the job scores its own code on the evaluation set and compares it with the last run
that was accepted (`<artifacts>/evaluation/accepted.json`), or with the committed reference when there is none or it
belongs to another version of the set. If the new code is worse, nothing is trained: every business keeps the
version its `latest.json` already names, and one ERROR line says which metrics regressed. If it passes, its report
becomes the new accepted one.
"""

import json
import os
import sys
import tempfile
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Final, TextIO

from .gate import REFERENCE_FILE, GateResult, compare, read_reference
from .generate import EVAL_SET_VERSION
from .score import EvaluationReport, evaluate

ACCEPTED_FILE: Final = Path("evaluation") / "accepted.json"


@dataclass(frozen=True)
class GateCheck:
    """What the gate decided before a retraining.

    Attributes:
        result: The verdict and its reasons.
        compared_with: `accepted` (the last accepted run) or `reference` (the committed one).
        report: The scores of this run.
    """

    result: GateResult
    compared_with: str
    report: EvaluationReport


def check_before_retraining(
    artifacts_root: Path,
    output: TextIO | None = None,
    score: Callable[[], EvaluationReport] | None = None,
    reference: Path = REFERENCE_FILE,
) -> GateCheck:
    """Score the code, compare it with the last accepted run, log one line, and accept it when it passed.

    Args:
        artifacts_root: The artifact root of the job, where `evaluation/accepted.json` lives.
        output: Where the line goes; standard output when omitted.
        score: The scoring of the set; `evaluate` when omitted.
        reference: The committed reference, used when no run was accepted yet.

    Returns:
        The decision; the caller trains nothing when `result.passed` is false.
    """
    report = (score or evaluate)()
    accepted = artifacts_root / ACCEPTED_FILE
    previous, compared_with = _previous_metrics(accepted, reference)
    result = compare(report.metrics, previous)
    if result.passed:
        _write_atomically(accepted, report.as_document())
    stream = output or sys.stdout
    stream.write(json.dumps(_log_entry(result, compared_with, report), ensure_ascii=False) + "\n")
    stream.flush()
    return GateCheck(result, compared_with, report)


def _previous_metrics(accepted: Path, reference: Path) -> tuple[dict[str, float], str]:
    """The last accepted metrics of the same version of the set, else the committed reference."""
    if accepted.is_file():
        try:
            document: dict[str, Any] = json.loads(accepted.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            document = {}
        if document.get("eval_set") == EVAL_SET_VERSION and isinstance(document.get("metrics"), dict):
            return {name: float(value) for name, value in document["metrics"].items()}, "accepted"
    return read_reference(reference), "reference"


def _log_entry(result: GateResult, compared_with: str, report: EvaluationReport) -> dict[str, Any]:
    """One structured line: the verdict, what it was compared with, the metrics and, when it failed, why."""
    verdict = "passed" if result.passed else "failed"
    message = f"evaluation gate={verdict} eval_set={EVAL_SET_VERSION} compared_with={compared_with}"
    if not result.passed:
        message += " action=kept_previous_models reasons=" + "; ".join(result.reasons)
    return {
        "severity": "INFO" if result.passed else "ERROR",
        "message": message,
        "gate": verdict,
        "compared_with": compared_with,
        "metrics": report.metrics,
        "reasons": list(result.reasons),
    }


def _write_atomically(path: Path, content: dict[str, Any]) -> None:
    """Write JSON next to the target and rename it over, so a reader never sees half of it."""
    path.parent.mkdir(parents=True, exist_ok=True)
    handle, temporary = tempfile.mkstemp(dir=path.parent, prefix=f".{path.name}.", suffix=".tmp")
    try:
        with os.fdopen(handle, "w", encoding="utf-8") as file:
            json.dump(content, file, ensure_ascii=False, indent=2, sort_keys=True)
        os.replace(temporary, path)
    except BaseException:
        Path(temporary).unlink(missing_ok=True)
        raise
