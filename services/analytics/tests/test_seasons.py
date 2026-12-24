"""Tests of the seasons of a business (F5-05, ADR 0139). Every sale here is invented."""

import json
from collections.abc import Iterator
from datetime import date, timedelta
from pathlib import Path

import numpy as np
import polars as pl
import pytest
from fastapi.testclient import TestClient

from pos_analytics.assortment.cli import main as cli_main
from pos_analytics.forecast.baselines import moving_average_12, seasonal_average
from pos_analytics.forecast.series import TenantMismatchError
from pos_analytics.forecast.sources import DEMAND_SCHEMA, FrameSalesSource
from pos_analytics.main import app
from pos_analytics.owner_auth import CallerCheck, get_identity_verifier
from pos_analytics.seasons.api import SOURCE_VARIABLE, get_sales_source
from pos_analytics.seasons.detect import INSUFFICIENT_HISTORY, NOT_SEASONAL, SEASONAL, build_season_report
from pos_analytics.seasons.profile import annual_profile

FIRST_MONDAY = date(2024, 1, 1)
# Weeks 20 to 27 of every year sell four times the usual: a rainy-season product.
PEAK = range(20, 28)


def rainy_weeks(weeks: int, level: float = 10.0) -> list[float]:
    """A product whose demand climbs two weeks before its peak and holds it for eight weeks, every year."""
    values = []
    for week in range(weeks):
        position = week % 52
        if position in PEAK:
            values.append(level * 4)
        elif position in (18, 19):
            values.append(level * (2 if position == 18 else 3))
        else:
            values.append(level)
    return values


def noisy_weeks(weeks: int, seed: int) -> list[float]:
    """A product with no season at all: independent weeks around a level."""
    rng = np.random.default_rng(seed)
    return list(np.maximum(0, np.round(rng.normal(20, 6, weeks))))


def demand(tenant_id: str, series: dict[str, list[float]], start: date = FIRST_MONDAY, weekday: int = 5) -> pl.DataFrame:
    """Daily demand with one sale a week on `weekday` (Saturday by default), from whole units per week."""
    rows = [
        (tenant_id, product_id, "piece", start + timedelta(weeks=week, days=weekday), round(quantity * 1000))
        for product_id, weekly in series.items()
        for week, quantity in enumerate(weekly)
        if quantity > 0
    ]
    return pl.DataFrame(rows, schema=DEMAND_SCHEMA, orient="row")


def end_of(weeks: int, start: date = FIRST_MONDAY) -> date:
    return start + timedelta(weeks=weeks)


def products(report) -> dict[str, dict[str, object]]:  # noqa: ANN001 - a SeasonReport
    return {row["product_id"]: row for row in report.products.iter_rows(named=True)}


# History too short


def test_less_than_two_years_says_so_instead_of_guessing() -> None:
    source = FrameSalesSource(demand("tenant-a", {"waterproofing": rainy_weeks(60), "nails": noisy_weeks(60, 1)}))

    report = build_season_report("tenant-a", source, end_of(60))

    assert report.summary["annual_status"] == INSUFFICIENT_HISTORY
    assert report.summary["history"] == {"first_week": "2024-01-01", "end_week": "2025-02-24", "weeks": 60, "required_weeks": 104}
    assert "60 complete weeks of the 104 needed" in report.summary["annual_message"]
    assert report.summary["seasonal_products"] == 0
    assert set(report.products["status"]) == {INSUFFICIENT_HISTORY}
    assert report.products["peak_starts_on"].null_count() == report.products.height
    assert report.summary["business_season"] == {"status": INSUFFICIENT_HISTORY}


def test_a_product_born_late_in_a_long_history_is_not_judged() -> None:
    late = [0.0] * 80 + rainy_weeks(50)
    source = FrameSalesSource(demand("tenant-a", {"old": rainy_weeks(130), "new": late}))

    rows = products(build_season_report("tenant-a", source, end_of(130)))

    assert rows["old"]["status"] == SEASONAL
    assert rows["new"]["status"] == INSUFFICIENT_HISTORY


# Seasons found and dated


def test_a_yearly_peak_is_found_and_its_next_season_is_dated() -> None:
    source = FrameSalesSource(demand("tenant-a", {"waterproofing": rainy_weeks(130), "nails": noisy_weeks(130, 2)}))
    as_of = end_of(130)  # 2026-06-29, the week after week 25 of the third year: inside the peak.

    report = build_season_report("tenant-a", source, as_of)
    rows = products(report)

    rainy = rows["waterproofing"]
    assert rainy["status"] == SEASONAL
    assert rainy["strength"] > 0.9 and rainy["consistency"] > 0.9
    assert rainy["peak_lift"] > 1.0
    assert rainy["lead_weeks"] >= 1
    assert rainy["peak_starts_on"] <= as_of <= rainy["peak_ends_on"]
    assert rainy["rise_starts_on"] == rainy["peak_starts_on"] - timedelta(weeks=rainy["lead_weeks"])
    assert rainy["weeks_until_rise"] == 0
    assert rows["nails"]["status"] == NOT_SEASONAL
    assert report.products["product_id"][0] == "waterproofing"
    assert report.summary["seasonal_products"] == 1


def test_the_next_season_is_next_year_once_this_one_ended() -> None:
    source = FrameSalesSource(demand("tenant-a", {"waterproofing": rainy_weeks(150)}))
    as_of = end_of(150)

    rainy = products(build_season_report("tenant-a", source, as_of))["waterproofing"]

    assert rainy["rise_starts_on"] > as_of
    assert rainy["weeks_until_rise"] == (rainy["rise_starts_on"] - as_of).days // 7
    # Week 150 is week 46 of the yearly cycle; the climb of week 18 comes 24 weeks later, minus the lead.
    assert 20 <= rainy["weeks_until_rise"] <= 24
    assert rainy["peak_starts_on"] - rainy["rise_starts_on"] == timedelta(weeks=rainy["lead_weeks"])


def test_noise_is_not_called_a_season() -> None:
    series = {f"noise-{seed}": noisy_weeks(156, seed) for seed in range(10)}
    report = build_season_report("tenant-a", FrameSalesSource(demand("tenant-a", series)), end_of(156))

    assert report.summary["seasonal_products"] == 0


def test_the_same_sales_give_the_same_report() -> None:
    source = FrameSalesSource(demand("tenant-a", {"waterproofing": rainy_weeks(130), "nails": noisy_weeks(130, 3)}))

    first = build_season_report("tenant-a", source, end_of(130))
    second = build_season_report("tenant-a", source, end_of(130))

    assert first.products.equals(second.products)
    assert first.summary == second.summary


def test_rows_of_another_tenant_stop_the_analysis() -> None:
    class LeakySource(FrameSalesSource):
        def daily_demand(self, tenant_id: str) -> pl.DataFrame:
            return self._demand

    leaky = LeakySource(pl.concat([demand("tenant-a", {"x": rainy_weeks(10)}), demand("tenant-b", {"y": rainy_weeks(10)})]))
    with pytest.raises(TenantMismatchError):
        build_season_report("tenant-a", leaky, end_of(10))


def test_a_business_without_sales_is_an_error() -> None:
    with pytest.raises(ValueError):
        build_season_report("tenant-a", FrameSalesSource(demand("tenant-a", {})), end_of(10))


# Busy days of the week


def test_the_busiest_day_of_the_week_needs_eight_weeks() -> None:
    saturday = demand("tenant-a", {"nails": [5.0] * 12})
    monday = demand("tenant-a", {"glue": [5.0] * 12, "tape": [5.0] * 12}, weekday=0)
    report = build_season_report("tenant-a", FrameSalesSource(pl.concat([saturday, monday])), end_of(12))

    weekdays = report.summary["weekdays"]
    assert weekdays["status"] == "ok"
    assert weekdays["busiest"] == "monday"
    assert weekdays["index"]["monday"] == pytest.approx(7 * 2 / 3, abs=1e-4)

    short = build_season_report("tenant-a", FrameSalesSource(saturday), end_of(5))
    assert short.summary["weekdays"]["status"] == INSUFFICIENT_HISTORY


# The profile and the forecast baseline


def test_one_year_is_not_enough_for_a_profile() -> None:
    assert annual_profile(np.array(rainy_weeks(103))) is None
    assert annual_profile(np.array(rainy_weeks(104))) is not None


def test_the_seasonal_average_follows_the_season_and_needs_two_years() -> None:
    history = np.array(rainy_weeks(120))  # Week 120 is position 16 of the cycle: the ramp comes in two weeks.

    assert seasonal_average(np.array(rainy_weeks(100)), 4) is None
    forecast = seasonal_average(history, 8)
    assert forecast is not None
    assert forecast[-1] > 2.5 * forecast[0]


def test_the_seasonal_average_of_a_product_without_season_is_the_plain_average() -> None:
    history = np.array(noisy_weeks(120, 4))

    assert seasonal_average(history, 4) == pytest.approx(moving_average_12(history, 4))


# Command line and API


def test_the_command_line_prints_the_seasons(tmp_path: Path, capsys: pytest.CaptureFixture[str], monkeypatch: pytest.MonkeyPatch) -> None:
    source = FrameSalesSource(demand("tenant-a", {"waterproofing": rainy_weeks(130)}))
    monkeypatch.setattr("pos_analytics.assortment.cli.open_source", lambda spec: source)

    assert cli_main(["seasons", "--tenant", "tenant-a", "--source", "pos.db", "--as-of", end_of(130).isoformat()]) == 0

    body = json.loads(capsys.readouterr().out)
    assert body["summary"]["seasonal_products"] == 1
    assert body["products"][0]["status"] == SEASONAL
    assert isinstance(body["products"][0]["peak_starts_on"], str)


class FakeVerifier:
    def __init__(self, tenant_id: str, status: str = "owner") -> None:
        self.tenant_id = tenant_id
        self.status = status

    def check(self, access_token: str) -> CallerCheck:
        return CallerCheck(self.status, self.tenant_id)  # type: ignore[arg-type]


@pytest.fixture
def two_businesses() -> Iterator[None]:
    source = FrameSalesSource(pl.concat([
        demand("tenant-a", {"waterproofing": rainy_weeks(130)}),
        demand("tenant-b", {"heater": rainy_weeks(130), "fan": noisy_weeks(130, 5)}),
    ]))
    app.dependency_overrides[get_sales_source] = lambda: source
    yield
    app.dependency_overrides.clear()


def ask(tenant_id: str, status: str = "owner") -> tuple[int, dict[str, object]]:
    app.dependency_overrides[get_identity_verifier] = lambda: FakeVerifier(tenant_id, status)
    response = TestClient(app).get(
        "/seasons", params={"as_of": end_of(130).isoformat()}, headers={"Authorization": "Bearer token"}
    )
    return response.status_code, response.json()


def test_the_endpoint_returns_only_the_callers_own_seasons(two_businesses: None) -> None:
    status, body = ask("tenant-a")

    assert status == 200
    assert body["summary"]["tenant_id"] == "tenant-a"  # type: ignore[index]
    assert [row["product_id"] for row in body["products"]] == ["waterproofing"]  # type: ignore[union-attr]


def test_the_endpoint_needs_an_owner(two_businesses: None) -> None:
    status, _ = ask("tenant-a", "not_owner")
    assert status == 403


def test_the_endpoint_answers_404_for_a_business_without_sales(two_businesses: None) -> None:
    status, body = ask("tenant-c")
    assert (status, body) == (404, {"detail": "no_history"})


def test_the_endpoint_fails_closed_without_a_source(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv(SOURCE_VARIABLE, raising=False)
    monkeypatch.delenv("ANALYTICS_REGISTER_DB", raising=False)
    app.dependency_overrides[get_identity_verifier] = lambda: FakeVerifier("tenant-a")
    try:
        response = TestClient(app).get("/seasons", headers={"Authorization": "Bearer token"})
    finally:
        app.dependency_overrides.clear()
    assert (response.status_code, response.json()) == (503, {"detail": "seasons_not_configured"})
