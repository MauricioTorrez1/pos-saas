"""Tests of the per-tenant demand forecast (F5-10, ADR 0114). Every sale here is invented."""

import json
import sqlite3
from collections.abc import Iterator
from datetime import UTC, date, datetime, timedelta
from pathlib import Path

import numpy as np
import polars as pl
import pytest
from fastapi.testclient import TestClient

from pos_analytics.forecast.api import ARTIFACTS_VARIABLE, format_milli
from pos_analytics.forecast.artifacts import CHALLENGER_FILE, InvalidTenantError, latest_version_dir, tenant_dir
from pos_analytics.forecast.baselines import classify, croston, tsb
from pos_analytics.forecast.cli import main as cli_main
from pos_analytics.forecast.series import TenantMismatchError, build_weekly_series
from pos_analytics.forecast.sources import DEMAND_SCHEMA, FrameSalesSource, RegisterSqliteSource
from pos_analytics.forecast.training import TrainingConfig, predict, train_tenant
from pos_analytics.main import app
from pos_analytics.owner_auth import CallerCheck, get_identity_verifier

FIRST_MONDAY = date(2026, 1, 5)
NOW = datetime(2026, 12, 19, 18, 0, tzinfo=UTC)


def demand(tenant_id: str, series: dict[str, list[float]], unit: str = "piece") -> pl.DataFrame:
    """Daily demand with one sale on the Wednesday of each week, from whole units per week."""
    rows = [
        (tenant_id, product_id, unit, FIRST_MONDAY + timedelta(weeks=week, days=2), round(quantity * 1000))
        for product_id, weekly in series.items()
        for week, quantity in enumerate(weekly)
        if quantity > 0
    ]
    return pl.DataFrame(rows, schema=DEMAND_SCHEMA, orient="row")


def noisy_series(products: int, weeks: int, seed: int) -> dict[str, list[float]]:
    """Steady products whose weeks are independent noise around a level: nothing to learn beyond the average."""
    rng = np.random.default_rng(seed)
    return {
        f"noisy-{index}": list(np.maximum(0, np.round(rng.normal(20 + index, 8, weeks))))
        for index in range(products)
    }


def patterned_series(products: int, weeks: int) -> dict[str, list[float]]:
    """Products that alternate a busy and a quiet week: an average misses it, lags see it."""
    return {f"pattern-{index}": [30.0 + index if week % 2 == 0 else 2.0 for week in range(weeks)] for index in range(products)}


def end_of(weeks: int) -> date:
    """The day after the last of `weeks` weeks, so all of them are complete."""
    return FIRST_MONDAY + timedelta(weeks=weeks)


class SpySource(FrameSalesSource):
    """Records which tenants were asked for."""

    def __init__(self, frame: pl.DataFrame) -> None:
        super().__init__(frame)
        self.asked: list[str] = []

    def daily_demand(self, tenant_id: str) -> pl.DataFrame:
        self.asked.append(tenant_id)
        return super().daily_demand(tenant_id)


class LeakySource(FrameSalesSource):
    """A broken adapter that forgets to filter by tenant."""

    def daily_demand(self, tenant_id: str) -> pl.DataFrame:
        return self._demand


# Baselines


def test_croston_forecasts_the_average_rate_of_an_intermittent_series() -> None:
    history = np.array([0, 0, 6, 0, 0, 6, 0, 0, 6, 0, 0, 6], dtype=float)

    assert classify(history) == "intermittent"
    assert croston(history, 3) == pytest.approx([2.0, 2.0, 2.0])
    assert 0 < tsb(history, 1)[0] < 6


def test_tsb_fades_a_product_that_stopped_selling_but_croston_does_not() -> None:
    history = np.array([5, 5, 5, 5] + [0] * 20, dtype=float)

    assert croston(history, 1)[0] == pytest.approx(5.0)
    assert tsb(history, 1)[0] < 1.0


def test_segments_follow_how_often_and_how_evenly_products_sell() -> None:
    assert classify(np.zeros(10)) == "no_demand"
    assert classify(np.full(10, 4.0)) == "smooth"
    assert classify(np.array([1, 30, 2, 25, 1, 40], dtype=float)) == "erratic"
    assert classify(np.array([0, 0, 1, 0, 0, 40, 0, 0, 2, 0], dtype=float)) == "lumpy"


def test_an_intermittent_tenant_is_served_by_croston_or_tsb(tmp_path: Path) -> None:
    series = {"steady": [3.0] * 10} | {f"rare-{index}": [0, 0, 6, 0, 0, 6, 0, 0, 6, 0] for index in range(5)}

    result = train_tenant("tenant-a", FrameSalesSource(demand("tenant-a", series)), tmp_path, as_of=end_of(10), now=NOW)

    [decision] = [item for item in result.metadata["segments"] if item["segment"] == "intermittent"]
    assert decision["products"] == 5
    assert decision["method"] in {"croston", "tsb"}
    rare = next(product for product in result.forecast["products"] if product["product_id"] == "rare-0")
    assert 1000 <= rare["weeks"][0]["quantity_milli"] <= 3000


# Champion and challenger


def test_a_noisy_series_falls_back_to_the_baseline(tmp_path: Path) -> None:
    source = FrameSalesSource(demand("tenant-a", noisy_series(products=30, weeks=40, seed=7)))

    result = train_tenant("tenant-a", source, tmp_path, as_of=end_of(40), now=NOW)

    [decision] = [item for item in result.metadata["segments"] if item["products"] > 0]
    assert decision["challenger_wape"] is not None
    assert decision["method"] != "challenger"
    assert decision["reason"] == "baseline_not_beaten"
    assert not (result.version_dir / CHALLENGER_FILE).exists()


def test_the_challenger_is_published_only_where_it_wins(tmp_path: Path) -> None:
    source = FrameSalesSource(demand("tenant-a", patterned_series(products=30, weeks=30)))

    result = train_tenant("tenant-a", source, tmp_path, as_of=end_of(30), now=NOW)

    [decision] = result.metadata["segments"]
    assert decision["method"] == "challenger"
    assert decision["reason"] == "challenger_beats_baseline"
    assert decision["challenger_wape"] < decision["baseline_wape"] * 0.95
    assert (result.version_dir / CHALLENGER_FILE).is_file()
    busy, quiet = (week["quantity_milli"] for week in result.forecast["products"][0]["weeks"][:2])
    assert busy > quiet


def test_too_little_history_means_baselines_only_with_the_reason(tmp_path: Path) -> None:
    source = FrameSalesSource(demand("tenant-a", noisy_series(products=5, weeks=8, seed=3)))

    result = train_tenant("tenant-a", source, tmp_path, as_of=end_of(8), now=NOW)

    assert result.metadata["insufficient_history"] is True
    assert result.metadata["challenger_trained"] is False
    assert {item["reason"] for item in result.metadata["segments"]} == {"insufficient_history"}
    assert all(item["challenger_wape"] is None for item in result.metadata["segments"])


def test_the_backtest_is_deterministic_for_a_seed(tmp_path: Path) -> None:
    frame = demand("tenant-a", noisy_series(products=20, weeks=30, seed=11) | patterned_series(products=10, weeks=30))

    first = train_tenant("tenant-a", FrameSalesSource(frame), tmp_path / "one", as_of=end_of(30), now=NOW)
    second = train_tenant("tenant-a", FrameSalesSource(frame), tmp_path / "two", as_of=end_of(30), now=NOW)

    assert first.metadata["config"]["seed"] == 42
    assert first.metadata["backtest"] == second.metadata["backtest"]
    assert first.metadata["segments"] == second.metadata["segments"]
    assert first.forecast == second.forecast
    assert any(item["challenger_wape"] is not None for item in first.metadata["segments"])


# Tenant isolation


def test_a_model_trained_for_one_tenant_never_sees_another_tenants_rows(tmp_path: Path) -> None:
    tenant_a = demand("tenant-a", {"drill": [2.0] * 14})
    tenant_b = demand("tenant-b", {"drill": [900.0] * 14, "only-b": [50.0] * 14})
    source = SpySource(pl.concat([tenant_a, tenant_b]))

    result = train_tenant("tenant-a", source, tmp_path, as_of=end_of(14), now=NOW)

    assert source.asked == ["tenant-a"]
    assert result.metadata["tenant_id"] == result.forecast["tenant_id"] == "tenant-a"
    assert [product["product_id"] for product in result.forecast["products"]] == ["drill"]
    assert all(week["quantity_milli"] == 2000 for week in result.forecast["products"][0]["weeks"])
    assert result.version_dir.parent == tenant_dir(tmp_path, "tenant-a")
    assert not tenant_dir(tmp_path, "tenant-b").exists()


def test_training_another_tenant_leaves_the_first_tenants_model_alone(tmp_path: Path) -> None:
    source = FrameSalesSource(pl.concat([demand("tenant-a", {"drill": [2.0] * 14}), demand("tenant-b", {"saw": [7.0] * 14})]))
    first = train_tenant("tenant-a", source, tmp_path, as_of=end_of(14), now=NOW)

    train_tenant("tenant-b", source, tmp_path, as_of=end_of(14), now=NOW + timedelta(hours=1))

    assert latest_version_dir(tmp_path, "tenant-a") == first.version_dir
    assert json.loads((first.version_dir / "forecast.json").read_text())["products"][0]["product_id"] == "drill"


def test_rows_of_another_tenant_stop_the_training(tmp_path: Path) -> None:
    frame = pl.concat([demand("tenant-a", {"drill": [2.0] * 14}), demand("tenant-b", {"saw": [7.0] * 14})])

    with pytest.raises(TenantMismatchError):
        build_weekly_series(frame, "tenant-a")
    with pytest.raises(TenantMismatchError):
        train_tenant("tenant-a", LeakySource(frame), tmp_path, now=NOW)
    assert not tenant_dir(tmp_path, "tenant-a").exists()


@pytest.mark.parametrize("tenant_id", ["../tenant-b", "a/b", "", ".", "tenant a"])
def test_a_tenant_id_that_could_be_a_path_is_refused(tmp_path: Path, tenant_id: str) -> None:
    with pytest.raises(InvalidTenantError):
        tenant_dir(tmp_path, tenant_id)


# Register database


def register_database(path: Path, *, with_moves: bool = False) -> Path:
    """A register database with only the tables the source reads."""
    connection = sqlite3.connect(path)
    connection.executescript(
        """
        CREATE TABLE sale (id TEXT PRIMARY KEY, tenant_id TEXT, status TEXT, total_cents INTEGER,
                           occurred_at TEXT, resolved_at TEXT, business_at TEXT);
        CREATE TABLE sale_line (id TEXT PRIMARY KEY, tenant_id TEXT, sale_id TEXT, product_id TEXT, unit TEXT,
                                quantity_milli INTEGER);
        CREATE TABLE sale_return (id TEXT PRIMARY KEY, tenant_id TEXT, sale_id TEXT, total_cents INTEGER);
        CREATE TABLE sale_return_line (id TEXT PRIMARY KEY, tenant_id TEXT, return_id TEXT, sale_line_id TEXT,
                                       quantity_milli INTEGER);
        """
    )
    if with_moves:
        connection.execute("CREATE TABLE sale_day_current (sale_id TEXT PRIMARY KEY, to_day TEXT, business_at TEXT)")
    connection.commit()
    connection.close()
    return path


def add_sale(
    path: Path, sale_id: str, tenant_id: str, resolved_at: str, product_id: str, quantity_milli: int, status: str = "completed"
) -> None:
    """Add a sale of one line that costs 100 pesos."""
    with sqlite3.connect(path) as connection:
        connection.execute(
            "INSERT INTO sale VALUES (?, ?, ?, 10000, ?, ?, NULL)", (sale_id, tenant_id, status, resolved_at, resolved_at)
        )
        connection.execute(
            "INSERT INTO sale_line VALUES (?, ?, ?, ?, 'piece', ?)", (f"{sale_id}-1", tenant_id, sale_id, product_id, quantity_milli)
        )


def add_return(path: Path, sale_id: str, tenant_id: str, total_cents: int, quantity_milli: int) -> None:
    """Give back part or all of a sale."""
    with sqlite3.connect(path) as connection:
        connection.execute("INSERT INTO sale_return VALUES (?, ?, ?, ?)", (f"r-{sale_id}", tenant_id, sale_id, total_cents))
        connection.execute(
            "INSERT INTO sale_return_line VALUES (?, ?, ?, ?, ?)",
            (f"rl-{sale_id}", tenant_id, f"r-{sale_id}", f"{sale_id}-1", quantity_milli),
        )


def test_the_register_source_reads_only_the_demand_of_one_tenant(tmp_path: Path) -> None:
    path = register_database(tmp_path / "pos.db")
    add_sale(path, "kept", "tenant-a", "2026-03-03T02:00:00.000Z", "drill", 2000)
    add_sale(path, "abandoned", "tenant-a", "2026-03-03T18:00:00.000Z", "drill", 5000, status="cancelled")
    add_sale(path, "cancelled", "tenant-a", "2026-03-03T19:00:00.000Z", "drill", 7000)
    add_return(path, "cancelled", "tenant-a", total_cents=10000, quantity_milli=7000)
    add_sale(path, "partial", "tenant-a", "2026-03-04T18:00:00.000Z", "saw", 3000)
    add_return(path, "partial", "tenant-a", total_cents=3000, quantity_milli=1000)
    add_sale(path, "other-business", "tenant-b", "2026-03-04T18:00:00.000Z", "saw", 9000)

    rows = RegisterSqliteSource(path).daily_demand("tenant-a")

    assert rows.to_dicts() == [
        {"tenant_id": "tenant-a", "product_id": "drill", "unit": "piece", "day": date(2026, 3, 2), "quantity_milli": 2000},
        {"tenant_id": "tenant-a", "product_id": "saw", "unit": "piece", "day": date(2026, 3, 4), "quantity_milli": 2000},
    ]


def test_the_register_source_counts_a_moved_sale_on_its_new_day(tmp_path: Path) -> None:
    path = register_database(tmp_path / "pos.db", with_moves=True)
    add_sale(path, "moved", "tenant-a", "2026-03-10T18:00:00.000Z", "drill", 1000)
    with sqlite3.connect(path) as connection:
        connection.execute("INSERT INTO sale_day_current VALUES ('moved', '2026-03-09', '2026-03-09T18:00:00.000Z')")

    rows = RegisterSqliteSource(path).daily_demand("tenant-a")

    assert rows["day"].to_list() == [date(2026, 3, 9)]


# Command line and endpoint


def store_with_weeks(path: Path, tenant_id: str, weeks: int) -> Path:
    """A register database with a few sales a week for `weeks` weeks."""
    register_database(path)
    for week in range(weeks):
        for product, quantity in (("drill", 2000), ("saw", 1000 + 500 * (week % 3))):
            day = FIRST_MONDAY + timedelta(weeks=week, days=2)
            add_sale(path, f"{tenant_id}-{product}-{week}", tenant_id, f"{day.isoformat()}T18:00:00.000Z", product, quantity)
    return path


def test_the_command_line_trains_and_predicts(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    source = store_with_weeks(tmp_path / "pos.db", "tenant-a", weeks=14)
    common = ["--tenant", "tenant-a", "--source", str(source), "--artifacts", str(tmp_path / "artifacts")]

    assert cli_main(["train", *common, "--as-of", end_of(14).isoformat()]) == 0
    summary = json.loads(capsys.readouterr().out)
    assert cli_main(["predict", *common, "--as-of", end_of(14).isoformat()]) == 0
    forecast = json.loads(capsys.readouterr().out)

    assert summary["tenant_id"] == "tenant-a"
    assert summary["training_window"]["weeks"] == 14
    assert {product["product_id"] for product in forecast["products"]} == {"drill", "saw"}
    assert forecast["first_week"] == end_of(14).isoformat()


def test_the_command_line_rejects_a_missing_database(tmp_path: Path) -> None:
    code = cli_main(["train", "--tenant", "tenant-a", "--source", str(tmp_path / "none.db"), "--artifacts", str(tmp_path)])

    assert code == 2


def test_predict_reuses_the_published_choice_on_newer_sales(tmp_path: Path) -> None:
    train_tenant("tenant-a", FrameSalesSource(demand("tenant-a", {"drill": [2.0] * 14})), tmp_path, as_of=end_of(14), now=NOW)

    forecast = predict("tenant-a", FrameSalesSource(demand("tenant-a", {"drill": [2.0] * 14 + [6.0] * 4})), tmp_path, end_of(18))

    assert forecast["first_week"] == end_of(18).isoformat()
    assert forecast["products"][0]["weeks"][0]["quantity_milli"] > 2000


class FakeVerifier:
    def __init__(self, tenant_id: str) -> None:
        self.tenant_id = tenant_id

    def check(self, access_token: str) -> CallerCheck:
        return CallerCheck("owner", self.tenant_id)


@pytest.fixture
def trained_root(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[Path]:
    source = FrameSalesSource(pl.concat([demand("tenant-a", {"drill": [2.5] * 14}), demand("tenant-b", {"saw": [7.0] * 14})]))
    train_tenant("tenant-a", source, tmp_path, as_of=end_of(14), now=NOW)
    train_tenant("tenant-b", source, tmp_path, as_of=end_of(14), now=NOW)
    monkeypatch.setenv(ARTIFACTS_VARIABLE, str(tmp_path))
    yield tmp_path
    app.dependency_overrides.clear()


def ask_forecast(tenant_id: str) -> tuple[int, dict[str, object]]:
    app.dependency_overrides[get_identity_verifier] = lambda: FakeVerifier(tenant_id)
    response = TestClient(app).get("/demand-forecast", headers={"Authorization": "Bearer token"})
    return response.status_code, response.json()


def test_the_endpoint_returns_only_the_callers_own_forecast(trained_root: Path) -> None:
    status, body = ask_forecast("tenant-a")

    assert status == 200
    assert body["tenant_id"] == "tenant-a"
    assert body["insufficient_history"] is False
    [product] = body["products"]  # type: ignore[misc]
    assert product["product_id"] == "drill"
    assert product["weeks"][0]["quantity"] == "2.500"


def test_the_endpoint_answers_404_for_a_business_never_trained(trained_root: Path) -> None:
    assert ask_forecast("tenant-c") == (404, {"detail": "no_forecast"})


def test_the_endpoint_needs_an_owner_token(trained_root: Path) -> None:
    app.dependency_overrides[get_identity_verifier] = lambda: FakeVerifier("tenant-a")

    assert TestClient(app).get("/demand-forecast").status_code == 401


def test_the_endpoint_fails_closed_without_an_artifact_root(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv(ARTIFACTS_VARIABLE, raising=False)
    app.dependency_overrides[get_identity_verifier] = lambda: FakeVerifier("tenant-a")
    try:
        response = TestClient(app).get("/demand-forecast", headers={"Authorization": "Bearer token"})
    finally:
        app.dependency_overrides.clear()

    assert response.status_code == 503


def test_quantities_are_written_with_three_decimals() -> None:
    assert format_milli(0) == "0.000"
    assert format_milli(12_500) == "12.500"
    assert format_milli(7) == "0.007"


# Model health (panel «Análisis»)


def ask_health(tenant_id: str) -> tuple[int, dict[str, object]]:
    app.dependency_overrides[get_identity_verifier] = lambda: FakeVerifier(tenant_id)
    response = TestClient(app).get("/model-health", headers={"Authorization": "Bearer token"})
    return response.status_code, response.json()


def test_model_health_reports_the_champion_against_the_baseline(trained_root: Path) -> None:
    status, body = ask_health("tenant-a")

    assert status == 200
    assert body["tenant_id"] == "tenant-a"
    assert body["history_weeks"] == 14
    assert body["min_history_weeks"] == 12
    assert body["insufficient_history"] is False
    assert body["trained_at"] == NOW.isoformat()
    assert body["products"] == 1
    [segment] = body["segments"]  # type: ignore[misc]
    assert segment["products"] == 1
    assert segment["baseline_method"]
    assert segment["champion"] in {"challenger", segment["baseline_method"]}


def test_model_health_says_when_the_history_is_too_short(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    source = FrameSalesSource(demand("tenant-a", {"drill": [3.0] * 4}))
    train_tenant("tenant-a", source, tmp_path, as_of=end_of(4), now=NOW)
    monkeypatch.setenv(ARTIFACTS_VARIABLE, str(tmp_path))
    try:
        status, body = ask_health("tenant-a")
    finally:
        app.dependency_overrides.clear()

    assert status == 200
    assert body["history_weeks"] == 4
    assert body["insufficient_history"] is True
    assert all(segment["reason"] == "insufficient_history" for segment in body["segments"])  # type: ignore[union-attr]
    assert all(segment["challenger_wape"] is None for segment in body["segments"])  # type: ignore[union-attr]


def test_model_health_never_shows_another_business(trained_root: Path) -> None:
    assert ask_health("tenant-c") == (404, {"detail": "no_forecast"})
    status, body = ask_health("tenant-b")
    assert status == 200
    assert body["tenant_id"] == "tenant-b"


def test_model_health_needs_an_owner_token(trained_root: Path) -> None:
    app.dependency_overrides[get_identity_verifier] = lambda: FakeVerifier("tenant-a")

    assert TestClient(app).get("/model-health").status_code == 401
