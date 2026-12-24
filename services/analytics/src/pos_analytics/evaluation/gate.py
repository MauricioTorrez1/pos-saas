"""The quality gate of the suggestions: does the current code score worse than before on the evaluation set (ADR 0139)?

Each gated metric has a direction, a tolerance against the scores it is compared with, and sometimes an absolute
limit that holds whatever came before (the forecast must beat the naive one; the pair below the margin must never be
shown; a business without history must be told so). The tolerances absorb nothing random, because the set and the
code are deterministic: they only leave room for a deliberate, small trade-off that a person approves by updating
`reference.json` in the same pull request.
"""

import json
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Final, Literal

from .generate import EVAL_SET_VERSION

REFERENCE_FILE: Final = Path(__file__).parent / "data" / EVAL_SET_VERSION / "reference.json"


@dataclass(frozen=True)
class MetricRule:
    """How one metric may move.

    Attributes:
        better: `lower` or `higher`.
        tolerance: Largest move in the worse direction, in the metric's own units.
        limit: Value the metric may never cross in the worse direction, when there is one.
    """

    better: Literal["lower", "higher"]
    tolerance: float
    limit: float | None = None


GATE_RULES: Final[dict[str, MetricRule]] = {
    "forecast.wape": MetricRule("lower", 0.01),
    "forecast.wape_vs_naive": MetricRule("lower", 0.02, limit=1.0),
    "forecast.mae_units": MetricRule("lower", 0.15),
    "combos.precision": MetricRule("higher", 0.05),
    "combos.recall": MetricRule("higher", 0.05),
    "combos.below_margin_left_out": MetricRule("higher", 0.0, limit=1.0),
    "seasons.precision": MetricRule("higher", 0.05),
    "seasons.recall": MetricRule("higher", 0.05),
    "seasons.peak_week_error": MetricRule("lower", 1.0),
    "seasons.lead_week_error": MetricRule("lower", 1.0),
    "seasons.insufficient_history_said": MetricRule("higher", 0.0, limit=1.0),
}


@dataclass(frozen=True)
class GateResult:
    """The verdict of the gate.

    Attributes:
        passed: Whether no metric regressed beyond its tolerance or crossed its limit.
        reasons: One sentence per failing metric, empty when it passed.
    """

    passed: bool
    reasons: tuple[str, ...]


def compare(current: dict[str, float], previous: dict[str, float]) -> GateResult:
    """Grade the current metrics against earlier ones with `GATE_RULES`.

    Args:
        current: The metrics of this run.
        previous: The metrics it must not be worse than, usually the committed reference or the last accepted run.

    Returns:
        The verdict. A gated metric missing from `current` fails; one missing from `previous` is only checked
        against its limit.
    """
    reasons = []
    for name, rule in GATE_RULES.items():
        reason = _check(name, rule, current.get(name), previous.get(name))
        if reason:
            reasons.append(reason)
    return GateResult(not reasons, tuple(reasons))


def read_reference(path: Path = REFERENCE_FILE) -> dict[str, float]:
    """Read the metrics of a reference or accepted report.

    Args:
        path: A JSON report with a `metrics` object.

    Returns:
        Its metrics.
    """
    document: dict[str, Any] = json.loads(path.read_text(encoding="utf-8"))
    return {name: float(value) for name, value in document["metrics"].items()}


def _check(name: str, rule: MetricRule, current: float | None, previous: float | None) -> str | None:
    """Say why one metric fails, or `None` when it passes."""
    if current is None:
        return f"{name} could not be measured"
    sign = 1.0 if rule.better == "lower" else -1.0
    if rule.limit is not None and sign * (current - rule.limit) > 0:
        return f"{name}={current:.4f} crosses its limit {rule.limit:.4f}"
    if previous is not None and sign * (current - previous) > rule.tolerance + 1e-9:
        return f"{name}={current:.4f} is worse than {previous:.4f} by more than {rule.tolerance:.4f}"
    return None
