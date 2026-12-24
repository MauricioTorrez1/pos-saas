"""F5-18: the weekly retraining trains every business and logs one line each (ADR 0124)."""

import io
import json
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest

from pos_analytics.forecast.artifacts import METADATA_FILE, latest_version_dir
from pos_analytics.forecast.cli import main as forecast_cli
from pos_analytics.forecast.postgres_source import PASSWORD_VARIABLE, PostgresSalesSource
from pos_analytics.forecast.retrain import FAILED, NO_SALES, TRAINED, parse_tenants, retrain_all
from pos_analytics.forecast.sources import SourceError

# The container and the store of the parity test: a few weeks of sales, so both businesses lack history.
from test_postgres_source import (  # noqa: F401 - core_database is a fixture used by name
    ANALYTICS_PASSWORD,
    TENANT_A,
    TENANT_B,
    CoreDatabase,
    core_database,
)

EMPTY_TENANT = "019a4c00-0000-7000-8000-00000000000c"


@pytest.fixture(autouse=True)
def passing_evaluation_gate(monkeypatch: pytest.MonkeyPatch) -> None:
    """The evaluation gate has its own tests (test_evaluation.py); here it always passes and prints nothing."""
    passed = SimpleNamespace(result=SimpleNamespace(passed=True, reasons=()))
    monkeypatch.setattr("pos_analytics.evaluation.retraining.check_before_retraining", lambda *args, **kwargs: passed)


def metadata(segments: list[dict[str, Any]], insufficient: bool = False) -> dict[str, Any]:
    """The part of a `metadata.json` the summary reads."""
    return {
        "model_version": "20260316-20260321T120000Z",
        "training_window": {"weeks": 30},
        "products": 12,
        "insufficient_history": insufficient,
        "segments": segments,
    }


def segment(name: str, method: str, baseline: float | None, challenger: float | None, reason: str) -> dict[str, Any]:
    return {"segment": name, "method": method, "baseline_wape": baseline, "challenger_wape": challenger, "reason": reason}


def fake_training(results: dict[str, Any]):  # noqa: ANN201 - a test double
    """A `train_tenant` that answers from a table: metadata, or an exception to raise."""

    def train(tenant_id: str, *_: object, **__: object) -> SimpleNamespace:
        outcome = results[tenant_id]
        if isinstance(outcome, Exception):
            raise outcome
        return SimpleNamespace(metadata=outcome)

    return train


def lines(output: io.StringIO) -> list[dict[str, Any]]:
    return [json.loads(line) for line in output.getvalue().splitlines()]


def test_each_business_gets_one_line_with_its_champion_and_wape(tmp_path: Path) -> None:
    output = io.StringIO()
    train = fake_training({
        "a": metadata([segment("smooth", "challenger", 0.42, 0.31, "challenger_beats_baseline"),
                       segment("intermittent", "seasonal_naive", 0.55, 0.6, "baseline_not_beaten")]),
        "b": metadata([segment("smooth", "moving_average", 0.5, None, "insufficient_history")], insufficient=True),
    })

    runs = retrain_all(["a", "b"], SimpleNamespace(), tmp_path, output=output, train=train)  # type: ignore[arg-type]

    assert [run.status for run in runs] == [TRAINED, TRAINED]
    first, second = lines(output)
    assert first["message"] == (
        "forecast tenant=a status=trained version=20260316-20260321T120000Z weeks=30 products=12 "
        "insufficient_history=false smooth=challenger(wape=0.3100) intermittent=seasonal_naive(wape=0.5500)"
    )
    assert first["segments"]["smooth"]["challenger_won"] is True
    assert first["severity"] == "INFO"
    assert second["insufficient_history"] is True
    assert "insufficient_history=true" in second["message"]


def test_a_failing_business_never_stops_the_others(tmp_path: Path) -> None:
    output = io.StringIO()
    train = fake_training({
        "broken": SourceError("the core database could not be read: timeout"),
        "empty": ValueError("the tenant has no sales to learn from"),
        "fine": metadata([segment("smooth", "challenger", None, None, "no_demand_in_backtest")]),
    })

    runs = retrain_all(["broken", "empty", "fine"], SimpleNamespace(), tmp_path, output=output, train=train)  # type: ignore[arg-type]

    assert [run.status for run in runs] == [FAILED, NO_SALES, TRAINED]
    logged = lines(output)
    assert logged[0]["severity"] == "ERROR" and "timeout" in logged[0]["message"]
    assert logged[1]["message"] == "forecast tenant=empty status=no_sales"
    assert "smooth=challenger(wape=n/a)" in logged[2]["message"]


def test_the_list_of_businesses_accepts_commas_spaces_and_repeats() -> None:
    assert parse_tenants(" a, b\nc  a ,") == ["a", "b", "c"]
    assert parse_tenants("") == []


def test_retraining_from_the_core_publishes_each_business_apart(core_database: CoreDatabase, tmp_path: Path) -> None:
    source = PostgresSalesSource.from_url(core_database.analytics_url, {PASSWORD_VARIABLE: ANALYTICS_PASSWORD})
    output = io.StringIO()

    runs = retrain_all([TENANT_A, TENANT_B, EMPTY_TENANT], source, tmp_path, output=output)

    assert [run.status for run in runs] == [TRAINED, TRAINED, NO_SALES]
    for tenant in (TENANT_A, TENANT_B):
        version = latest_version_dir(tmp_path, tenant)
        assert version is not None
        written = json.loads((version / METADATA_FILE).read_text(encoding="utf-8"))
        assert written["tenant_id"] == tenant and written["source"] == "core_postgres"
        # A few weeks of sales: baselines only, and the line says so.
        assert written["insufficient_history"] is True
    assert all("insufficient_history=true" in line["message"] for line in lines(output)[:2])


def test_the_command_reads_its_configuration_from_the_environment(
    core_database: CoreDatabase, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setenv(PASSWORD_VARIABLE, ANALYTICS_PASSWORD)
    monkeypatch.setenv("RETRAIN_TENANTS", f"{TENANT_A},{TENANT_B}")
    monkeypatch.setenv("ANALYTICS_SOURCE", core_database.analytics_url)
    monkeypatch.setenv("ANALYTICS_FORECAST_DIR", str(tmp_path))

    assert forecast_cli(["retrain"]) == 0
    assert len(capsys.readouterr().out.splitlines()) == 2

    # One business that cannot be read makes the run fail at the end, after the others trained.
    assert forecast_cli(["retrain", "--tenants", f"not-a-uuid,{TENANT_A}"]) == 1
    logged = [json.loads(line) for line in capsys.readouterr().out.splitlines()]
    assert [item["status"] for item in logged] == [FAILED, TRAINED]


def test_the_command_refuses_a_missing_configuration_or_a_password_in_the_url(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.delenv("RETRAIN_TENANTS", raising=False)
    monkeypatch.delenv("ANALYTICS_SOURCE", raising=False)

    assert forecast_cli(["retrain", "--artifacts", str(tmp_path)]) == 2
    assert "RETRAIN_TENANTS" in capsys.readouterr().err
    assert forecast_cli(["retrain", "--artifacts", str(tmp_path), "--tenants", TENANT_A,
                         "--source", "postgres://pos_analytics:secret@db.example.com/postgres"]) == 2
    assert PASSWORD_VARIABLE in capsys.readouterr().err
