"""Tests of the fixed evaluation set and its quality gate (F5-15, ADR 0139). Every business in the set is invented."""

import io
import json
from pathlib import Path

import pytest

from pos_analytics.evaluation import retraining
from pos_analytics.evaluation.cli import main as evaluate_cli
from pos_analytics.evaluation.gate import GATE_RULES, REFERENCE_FILE, compare, read_reference
from pos_analytics.evaluation.generate import DATA_DIR, EVAL_SET_VERSION, generate
from pos_analytics.evaluation.retraining import ACCEPTED_FILE, check_before_retraining
from pos_analytics.evaluation.score import EvaluationReport, evaluate
from pos_analytics.forecast.cli import main as forecast_cli


@pytest.fixture(scope="module")
def current() -> EvaluationReport:
    """The scores of the code under test; computed once, because it trains every business of the set twice."""
    return evaluate()


def reference() -> dict[str, float]:
    return read_reference(REFERENCE_FILE)


def test_the_committed_set_is_what_the_generator_writes(tmp_path: Path) -> None:
    generate(tmp_path)

    for name in ("demand.csv", "products.csv", "baskets.csv", "truth.json"):
        assert (tmp_path / name).read_bytes() == (DATA_DIR / EVAL_SET_VERSION / name).read_bytes(), name


def test_the_current_code_does_not_regress_on_the_set(current: EvaluationReport) -> None:
    result = compare(current.metrics, reference())

    assert result.passed, result.reasons


def test_the_scores_match_the_committed_reference(current: EvaluationReport) -> None:
    # The set and the code are deterministic; only the floating point of the challenger differs a little between
    # Windows and Linux. Any larger move means the reference must be updated on purpose.
    assert current.metrics.keys() == reference().keys()
    for name, value in reference().items():
        assert current.metrics[name] == pytest.approx(value, abs=0.005), name


def test_the_forecast_beats_the_naive_one_and_seasons_are_honest(current: EvaluationReport) -> None:
    assert current.metrics["forecast.wape_vs_naive"] < 1.0
    assert current.metrics["seasons.insufficient_history_said"] == 1.0
    assert current.metrics["combos.below_margin_left_out"] == 1.0
    assert current.details["seasons"]["eval-young-30w"] == {"said_insufficient_history": True}


def test_every_gated_metric_is_in_the_reference() -> None:
    assert set(GATE_RULES) <= set(reference())


# The gate


@pytest.mark.parametrize(
    ("metric", "worse", "fragment"),
    [
        ("forecast.wape", 0.2035 + 0.02, "worse than 0.2035"),
        ("forecast.wape_vs_naive", 1.05, "crosses its limit 1.0000"),
        ("seasons.recall", 0.5, "worse than 1.0000"),
        ("seasons.insufficient_history_said", 0.0, "crosses its limit"),
        ("combos.below_margin_left_out", 0.0, "crosses its limit"),
    ],
)
def test_a_regression_beyond_its_tolerance_fails_with_a_reason(metric: str, worse: float, fragment: str) -> None:
    previous = reference()
    result = compare({**previous, metric: worse}, previous)

    assert not result.passed
    assert len(result.reasons) == 1
    assert result.reasons[0].startswith(metric) and fragment in result.reasons[0]


def test_a_move_within_the_tolerance_or_for_the_better_passes() -> None:
    previous = reference()
    moved = {**previous, "forecast.wape": previous["forecast.wape"] + 0.005, "seasons.recall": 1.0,
             "combos.precision": previous["combos.precision"] + 0.2}

    assert compare(moved, previous).passed


def test_a_metric_that_could_not_be_measured_fails() -> None:
    previous = reference()
    current = {name: value for name, value in previous.items() if name != "seasons.precision"}

    assert compare(current, previous).reasons == ("seasons.precision could not be measured",)


def test_the_command_fails_when_the_reference_is_better(tmp_path: Path, capsys: pytest.CaptureFixture[str],
                                                       monkeypatch: pytest.MonkeyPatch, current: EvaluationReport) -> None:
    monkeypatch.setattr("pos_analytics.evaluation.cli.evaluate", lambda: current)
    better = tmp_path / "reference.json"
    better.write_text(json.dumps({"eval_set": "v1", "metrics": {**current.metrics, "forecast.wape": 0.1}}), encoding="utf-8")

    assert evaluate_cli(["--reference", str(better)]) == 1
    body = json.loads(capsys.readouterr().out)
    assert body["passed"] is False
    assert body["reasons"][0].startswith("forecast.wape=")

    assert evaluate_cli([]) == 0


# The gate of the weekly retraining


def fake_report(**changes: float) -> EvaluationReport:
    return EvaluationReport({**reference(), **changes}, {})


def test_the_first_retraining_compares_with_the_reference_and_accepts_itself(tmp_path: Path) -> None:
    output = io.StringIO()

    check = check_before_retraining(tmp_path, output, score=fake_report)

    assert check.result.passed and check.compared_with == "reference"
    accepted = json.loads((tmp_path / ACCEPTED_FILE).read_text(encoding="utf-8"))
    assert accepted["eval_set"] == EVAL_SET_VERSION and accepted["metrics"] == reference()
    line = json.loads(output.getvalue())
    assert line["severity"] == "INFO" and line["gate"] == "passed"


def test_a_worse_model_than_the_last_accepted_one_is_refused_and_says_why(tmp_path: Path) -> None:
    better = reference()["forecast.wape"] - 0.05
    check_before_retraining(tmp_path, io.StringIO(), score=lambda: fake_report(**{"forecast.wape": better}))
    output = io.StringIO()

    check = check_before_retraining(tmp_path, output, score=fake_report)

    assert not check.result.passed and check.compared_with == "accepted"
    line = json.loads(output.getvalue())
    assert line["severity"] == "ERROR"
    assert "action=kept_previous_models" in line["message"]
    assert line["reasons"][0].startswith("forecast.wape=")
    # The refused run never replaces the accepted one.
    accepted = json.loads((tmp_path / ACCEPTED_FILE).read_text(encoding="utf-8"))
    assert accepted["metrics"]["forecast.wape"] == better


def test_an_accepted_report_of_another_set_version_is_ignored(tmp_path: Path) -> None:
    (tmp_path / ACCEPTED_FILE).parent.mkdir(parents=True)
    (tmp_path / ACCEPTED_FILE).write_text(json.dumps({"eval_set": "v0", "metrics": {"forecast.wape": 0.0}}), encoding="utf-8")

    check = check_before_retraining(tmp_path, io.StringIO(), score=fake_report)

    assert check.result.passed and check.compared_with == "reference"


def test_the_retraining_trains_nothing_when_the_gate_fails(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    trained: list[str] = []
    monkeypatch.setattr(retraining, "evaluate", lambda: fake_report(**{"seasons.recall": 0.0}))
    monkeypatch.setattr("pos_analytics.forecast.cli.open_source", lambda spec: object())
    monkeypatch.setattr("pos_analytics.forecast.cli.retrain_all", lambda *args, **kwargs: trained.append("ran") or [])

    code = forecast_cli(["retrain", "--tenants", "tenant-a", "--source", "pos.db", "--artifacts", str(tmp_path)])

    assert code == 1
    assert trained == []
    assert not (tmp_path / ACCEPTED_FILE).exists()


def test_the_retraining_trains_when_the_gate_passes(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    trained: list[str] = []
    monkeypatch.setattr(retraining, "evaluate", fake_report)
    monkeypatch.setattr("pos_analytics.forecast.cli.open_source", lambda spec: object())
    monkeypatch.setattr("pos_analytics.forecast.cli.retrain_all", lambda *args, **kwargs: trained.append("ran") or [])

    assert forecast_cli(["retrain", "--tenants", "tenant-a", "--source", "pos.db", "--artifacts", str(tmp_path)]) == 0
    assert trained == ["ran"]
