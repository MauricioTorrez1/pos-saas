"""Tests of the outcome of the suggestions (F5-09, ADR 0143). Every sale, forecast and promotion here is invented."""

import json
import sqlite3
from collections.abc import Iterator
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from typing import Any

import polars as pl
import pytest
from fastapi.testclient import TestClient

from pos_analytics.baskets.report import ComboConfig
from pos_analytics.baskets.rules import RuleConfig, measure_pairs, mine_pair_rules
from pos_analytics.evaluation.generate import DATA_DIR, EVAL_SET_VERSION
from pos_analytics.evaluation.score import (
    FORECAST_CUTS,
    FORECAST_HORIZON,
    EvaluationSource,
    _add_cut,
    _forecast_scores,
)
from pos_analytics.forecast.artifacts import FORECAST_FILE, InvalidTenantError, publish, tenant_dir
from pos_analytics.forecast.series import TenantMismatchError, build_weekly_series
from pos_analytics.forecast.sources import (
    BASKET_SCHEMA,
    DEMAND_SCHEMA,
    PRODUCT_SCHEMA,
    PROMOTION_LINE_SCHEMA,
    FrameSalesSource,
    PromotionDataUnavailable,
    RegisterSqliteSource,
)
from pos_analytics.forecast.training import TrainingConfig, train_tenant
from pos_analytics.main import app
from pos_analytics.outcomes.api import get_outcome_artifacts_root, get_outcome_source
from pos_analytics.outcomes.cli import main as cli_main
from pos_analytics.outcomes.combos import HELD, TOO_FEW_TICKETS, VANISHED, WEAKENED, measure_combo_outcomes
from pos_analytics.outcomes.forecasts import IMPROVING, NOT_ENOUGH_VERSIONS, WORSENING, score_published_forecasts
from pos_analytics.outcomes.promotions import (
    MEASURED,
    NO_BASELINE,
    NO_PROMOTION_DATA,
    NO_PROMOTIONS,
    RUNNING,
    measure_promotions,
)
from pos_analytics.owner_auth import CallerCheck, get_identity_verifier

MONDAY = date(2026, 6, 1)
PESO_E6 = 1_000_000


# Forecasts


def weekly_demand(tenant_id: str, weeks: dict[str, list[int]], start: date = MONDAY) -> pl.DataFrame:
    """One sale a week on Wednesday, in whole units."""
    rows = [
        (tenant_id, product_id, "piece", start + timedelta(weeks=week, days=2), units * 1_000)
        for product_id, series in weeks.items()
        for week, units in enumerate(series)
        if units
    ]
    return pl.DataFrame(rows, schema=DEMAND_SCHEMA, orient="row")


def forecast_document(tenant_id: str, first_week: date, quantities: dict[str, list[int]]) -> dict[str, Any]:
    """A `forecast.json` as training writes it, with whole units per week."""
    return {
        "tenant_id": tenant_id,
        "first_week": first_week.isoformat(),
        "horizon_weeks": max(len(weeks) for weeks in quantities.values()),
        "products": [
            {
                "product_id": product_id,
                "unit": "piece",
                "weeks": [
                    {"week_start": (first_week + timedelta(weeks=step)).isoformat(), "quantity_milli": units * 1_000}
                    for step, units in enumerate(weeks)
                ],
            }
            for product_id, weeks in quantities.items()
        ],
    }


def publish_forecast(root: Path, tenant_id: str, version: str, document: dict[str, Any]) -> None:
    document = {**document, "model_version": version, "trained_at": "2026-06-01T00:00:00+00:00"}
    publish(root, tenant_id, version, {FORECAST_FILE: document})


# Sales of weeks 0 to 5: the model trained after week 1 saw 10, the one after week 3 saw 12.
SOLD = {"cement": [10, 10, 12, 8, 12, 12]}


def test_a_forecast_is_scored_only_on_closed_weeks_beside_the_naive_one(tmp_path: Path) -> None:
    source = FrameSalesSource(weekly_demand("a", SOLD))
    week2 = MONDAY + timedelta(weeks=2)
    publish_forecast(tmp_path, "a", "v1", forecast_document("a", week2, {"cement": [11, 11, 11]}))

    # On the Monday of week 4 only weeks 2 and 3 have closed: misses 1 and 3 against sales 12 and 8.
    report = score_published_forecasts("a", source, tmp_path, MONDAY + timedelta(weeks=4))

    (version,) = report.versions
    assert version["product_weeks_scored"] == 2
    assert version["wape"] == pytest.approx(4 / 20)
    # The naive forecast repeats week 1 (10): misses 2 and 2.
    assert version["naive_wape"] == pytest.approx(4 / 20)
    assert version["wape_vs_naive"] == pytest.approx(1.0)
    assert version["mae_units"] == pytest.approx(2.0)
    assert report.summary["trend"] == NOT_ENOUGH_VERSIONS


def test_the_history_tells_whether_forecasts_are_improving(tmp_path: Path) -> None:
    source = FrameSalesSource(weekly_demand("a", SOLD))
    publish_forecast(tmp_path, "a", "v1", forecast_document("a", MONDAY + timedelta(weeks=2), {"cement": [5, 5]}))
    publish_forecast(tmp_path, "a", "v2", forecast_document("a", MONDAY + timedelta(weeks=4), {"cement": [12, 12]}))
    # A version whose first week has not closed waits; it is not scored as a perfect zero.
    publish_forecast(tmp_path, "a", "v3", forecast_document("a", MONDAY + timedelta(weeks=6), {"cement": [12]}))

    report = score_published_forecasts("a", source, tmp_path, MONDAY + timedelta(weeks=6))

    assert [row["model_version"] for row in report.versions] == ["v1", "v2"]
    assert report.versions[1]["wape"] == 0.0
    assert report.summary["trend"] == IMPROVING
    assert report.summary["published_versions"] == 3
    assert report.summary["versions_waiting_for_a_closed_week"] == 1
    assert report.products.row(0, named=True)["versions"] == 2


def test_a_worse_forecast_than_before_is_called_worsening(tmp_path: Path) -> None:
    source = FrameSalesSource(weekly_demand("a", SOLD))
    publish_forecast(tmp_path, "a", "v1", forecast_document("a", MONDAY + timedelta(weeks=2), {"cement": [10, 10]}))
    publish_forecast(tmp_path, "a", "v2", forecast_document("a", MONDAY + timedelta(weeks=4), {"cement": [2, 2]}))

    assert score_published_forecasts("a", source, tmp_path, MONDAY + timedelta(weeks=6)).summary["trend"] == WORSENING


def test_a_product_that_sold_nothing_counts_its_whole_forecast_as_a_miss(tmp_path: Path) -> None:
    source = FrameSalesSource(weekly_demand("a", SOLD))
    week2 = MONDAY + timedelta(weeks=2)
    publish_forecast(tmp_path, "a", "v1", forecast_document("a", week2, {"cement": [12], "lime": [3]}))

    report = score_published_forecasts("a", source, tmp_path, MONDAY + timedelta(weeks=3))

    lime = report.products.filter(pl.col("product_id") == "lime").row(0, named=True)
    assert lime["actual_milli"] == 0 and lime["forecast_milli"] == 3_000 and lime["wape"] is None
    assert report.summary["wape"] == pytest.approx(3 / 12)


def test_each_business_only_scores_its_own_forecasts(tmp_path: Path) -> None:
    demand = pl.concat([weekly_demand("a", SOLD), weekly_demand("b", {"cement": [100] * 6})])
    week2 = MONDAY + timedelta(weeks=2)
    publish_forecast(tmp_path, "a", "v1", forecast_document("a", week2, {"cement": [12]}))
    publish_forecast(tmp_path, "b", "v1", forecast_document("b", week2, {"cement": [1]}))

    report = score_published_forecasts("a", FrameSalesSource(demand), tmp_path, MONDAY + timedelta(weeks=3))

    assert report.summary["wape"] == 0.0
    with pytest.raises(FileNotFoundError):
        score_published_forecasts("c", FrameSalesSource(demand), tmp_path, MONDAY + timedelta(weeks=3))
    with pytest.raises(InvalidTenantError):
        score_published_forecasts("../a", FrameSalesSource(demand), tmp_path, MONDAY + timedelta(weeks=3))


def test_a_forecast_of_another_tenant_in_the_folder_stops_the_measurement(tmp_path: Path) -> None:
    publish_forecast(tmp_path, "a", "v1", forecast_document("b", MONDAY + timedelta(weeks=2), {"cement": [12]}))

    with pytest.raises(TenantMismatchError):
        score_published_forecasts("a", FrameSalesSource(weekly_demand("a", SOLD)), tmp_path, MONDAY + timedelta(weeks=3))


def test_retraining_keeps_every_published_version_and_matches_the_evaluation_set(tmp_path: Path) -> None:
    # The fixed evaluation set (F5-15) trains at two cuts and grades the four weeks after each against the naive
    # forecast; the measurement of real outcomes, on the same published forecasts, must give the very same numbers.
    source = EvaluationSource(DATA_DIR / EVAL_SET_VERSION)
    tenant_id = "eval-store-2y"
    end = source.end_of(tenant_id)
    full = build_weekly_series(source.daily_demand(tenant_id), tenant_id, end)
    rows = {key: index for index, key in enumerate(full.products)}
    expected = {"error": 0.0, "naive_error": 0.0, "actual": 0.0, "cells": 0}
    for step, cut in enumerate(FORECAST_CUTS):
        as_of = end - timedelta(weeks=cut)
        result = train_tenant(tenant_id, source, tmp_path, TrainingConfig(horizon=FORECAST_HORIZON), as_of=as_of,
                              now=datetime(2026, 12, 24, 12, step, tzinfo=UTC))
        _add_cut(expected, result.forecast, full.quantities, rows, (as_of - full.first_week).days // 7)

    report = score_published_forecasts(tenant_id, source, tmp_path, end)

    assert len([path for path in tenant_dir(tmp_path, tenant_id).iterdir() if path.is_dir()]) == len(FORECAST_CUTS)
    assert report.summary["scored_versions"] == len(FORECAST_CUTS)
    scores = _forecast_scores(expected)
    for name in ("wape", "naive_wape", "wape_vs_naive", "mae_units"):
        assert report.summary[name] == pytest.approx(scores[name], abs=1e-4)


# Combos


SUGGESTED_ON = date(2026, 7, 1)


class FrameBasketSource:
    """Catalog and tickets in memory; it filters by tenant like any other source."""

    kind = "frame"

    def __init__(self, products: list[tuple[object, ...]], lines: list[tuple[object, ...]]) -> None:
        self._products = pl.DataFrame(products, schema=PRODUCT_SCHEMA, orient="row")
        self._lines = pl.DataFrame(lines, schema=BASKET_SCHEMA, orient="row")

    def products(self, tenant_id: str) -> pl.DataFrame:
        return self._products.filter(pl.col("tenant_id") == tenant_id)

    def basket_lines(self, tenant_id: str) -> pl.DataFrame:
        return self._lines.filter(pl.col("tenant_id") == tenant_id)


PRICES = {"hammer": 200, "nails": 50, "paint": 300, "brush": 60, "glue": 40, "tape": 30}


def catalog(tenant: str) -> list[tuple[object, ...]]:
    return [(tenant, name, "piece", price // 2 * PESO_E6, True, False, MONDAY) for name, price in PRICES.items()]


def tickets(tenant: str, baskets: list[list[str]], day: date, prefix: str) -> list[tuple[object, ...]]:
    return [
        (tenant, f"{prefix}-{index}", product, "piece", day, 1_000, PRICES[product] * 100)
        for index, basket in enumerate(baskets)
        for product in basket
    ]


def combo_store(after: list[list[str]], tenant: str = "a") -> FrameBasketSource:
    """Before the suggestion two pairs sell together; `after` is what the customers bought from that day on."""
    before = [["hammer", "nails"]] * 10 + [["paint", "brush"]] * 10 + [["glue"], ["tape"]] * 20
    lines = tickets(tenant, before, SUGGESTED_ON - timedelta(days=5), "before")
    lines += tickets(tenant, after, SUGGESTED_ON + timedelta(days=3), "after")
    return FrameBasketSource(catalog(tenant), lines)


def statuses(source: FrameBasketSource, follow_days: int = 28) -> dict[tuple[str, str], str]:
    report = measure_combo_outcomes("a", source, SUGGESTED_ON, SUGGESTED_ON + timedelta(days=60), follow_days=follow_days)
    return {(row["product_a"], row["product_b"]): row["status"] for row in report.pairs.iter_rows(named=True)}


def test_a_pair_that_keeps_selling_together_held_and_one_bought_apart_vanished() -> None:
    after = [["hammer", "nails"]] * 8 + [["paint"]] * 6 + [["brush"]] * 6 + [["glue"], ["tape"]] * 10
    source = combo_store(after)

    report = measure_combo_outcomes("a", source, SUGGESTED_ON, SUGGESTED_ON + timedelta(days=60))

    assert statuses(source) == {("hammer", "nails"): HELD, ("brush", "paint"): VANISHED}
    held = report.pairs.filter(pl.col("status") == HELD).row(0, named=True)
    assert held["realized_attach_rate"] == 1.0 and held["suggested_attach_rate"] == 1.0
    assert held["lift_ratio"] == pytest.approx(held["realized_lift"] / held["suggested_lift"], abs=1e-4)
    assert report.summary["held_share"] == 0.5
    assert report.summary["window_complete"] is True
    assert report.summary["by_status"][VANISHED] == 1


def test_a_pair_bought_together_less_often_weakened() -> None:
    # Hammer and nails meet in 11 of 40 tickets and each sells in 20: lift 11 x 40 / (20 x 20) = 1.1, above chance
    # (1.0) and below the minimum (1.2).
    after = [["hammer", "nails"]] * 11 + [["hammer"]] * 9 + [["nails"]] * 9 + [["glue"]] * 11
    assert statuses(combo_store(after))[("hammer", "nails")] == WEAKENED


def test_a_window_with_too_few_tickets_says_nothing_yet() -> None:
    after = [["hammer", "nails"]] * 2 + [["paint", "brush"]] * 8
    found = statuses(combo_store(after))
    assert found[("hammer", "nails")] == TOO_FEW_TICKETS
    assert found[("brush", "paint")] == HELD


def test_an_open_follow_window_is_flagged_and_reads_no_ticket_after_the_measurement_day() -> None:
    after = [["hammer", "nails"]] * 8
    report = measure_combo_outcomes("a", combo_store(after), SUGGESTED_ON, SUGGESTED_ON + timedelta(days=2))

    assert report.summary["window_complete"] is False
    assert report.summary["follow_baskets"] == 0


def test_the_measurement_day_must_follow_the_suggestion() -> None:
    with pytest.raises(ValueError):
        measure_combo_outcomes("a", combo_store([]), SUGGESTED_ON, SUGGESTED_ON)
    with pytest.raises(ValueError):
        measure_combo_outcomes("a", combo_store([]), SUGGESTED_ON, SUGGESTED_ON + timedelta(days=9), follow_days=0)


def test_measuring_a_pair_gives_the_same_numbers_as_mining_it() -> None:
    lines = pl.DataFrame(
        tickets("a", [["hammer", "nails"]] * 6 + [["hammer"]] * 3 + [["glue"]] * 5, SUGGESTED_ON, "t"),
        schema=BASKET_SCHEMA, orient="row",
    )
    mined = mine_pair_rules(lines, RuleConfig(min_baskets_together=2, min_lift=1.0))

    measured = measure_pairs(lines, mined.pairs.select("product_a", "product_b"))

    assert measured.rows() == mined.pairs.rows()


def test_a_suggested_pair_never_seen_again_has_zero_lift() -> None:
    lines = pl.DataFrame(tickets("a", [["glue"]] * 3, SUGGESTED_ON, "t"), schema=BASKET_SCHEMA, orient="row")
    pairs = pl.DataFrame({"product_a": ["hammer"], "product_b": ["nails"]})

    row = measure_pairs(lines, pairs).row(0, named=True)

    assert (row["baskets_together"], row["baskets_a"], row["lift"]) == (0, 0, 0.0)


def test_the_combo_outcome_reads_only_its_own_business() -> None:
    after = [["hammer", "nails"]] * 8 + [["paint", "brush"]] * 8
    source = combo_store(after)
    other = combo_store([["hammer"], ["nails"]] * 40, tenant="b")
    both = FrameBasketSource(
        catalog("a") + catalog("b"),
        list(source.basket_lines("a").iter_rows()) + list(other.basket_lines("b").iter_rows()),
    )
    assert set(statuses(both).values()) == {HELD}


# Promotions


RUN_START = date(2026, 7, 10)


class FramePromotionSource:
    """Catalog and promoted ticket lines in memory."""

    kind = "frame"

    def __init__(self, products: list[tuple[object, ...]], lines: list[tuple[object, ...]]) -> None:
        self._products = pl.DataFrame(products, schema=PRODUCT_SCHEMA, orient="row")
        self._lines = pl.DataFrame(lines, schema=PROMOTION_LINE_SCHEMA, orient="row")

    def products(self, tenant_id: str) -> pl.DataFrame:
        return self._products.filter(pl.col("tenant_id") == tenant_id)

    def promotion_lines(self, tenant_id: str) -> pl.DataFrame:
        return self._lines.filter(pl.col("tenant_id") == tenant_id)


def daily_lines(tenant: str, product: str, start: date, days: int, units: int, price_cents: int,
                rule: str | None = None) -> list[tuple[object, ...]]:
    return [
        (tenant, f"{product}-{start}-{day}", product, "piece", start + timedelta(days=day), units * 1_000,
         units * price_cents, rule)
        for day in range(days)
    ]


def promotion_store(cost_of_paint: int | None = 60, pre_days: int = 10) -> FramePromotionSource:
    """Paint sells 2 a day at $100; for 10 days rule `r1` sells it at $90 and it sells 5 a day. The rest of the
    store (cement) sells 10 % more in those days."""
    lines = daily_lines("a", "paint", RUN_START - timedelta(days=pre_days), pre_days, 2, 10_000)
    lines += daily_lines("a", "paint", RUN_START, 10, 5, 9_000, "r1")
    lines += daily_lines("a", "cement", RUN_START - timedelta(days=10), 10, 10, 20_000)
    lines += daily_lines("a", "cement", RUN_START, 10, 11, 20_000)
    products = [
        ("a", "paint", "piece", None if cost_of_paint is None else cost_of_paint * PESO_E6, True, False, MONDAY),
        ("a", "cement", "piece", 150 * PESO_E6, True, False, MONDAY),
    ]
    return FramePromotionSource(products, lines)


def test_a_promotion_is_measured_against_the_days_before_and_the_rest_of_the_store() -> None:
    report = measure_promotions("a", promotion_store(), RUN_START + timedelta(days=30))

    (rule,) = report.rules
    assert rule["status"] == MEASURED and rule["days"] == 10
    assert rule["pre_period"] == {"start": "2026-06-30", "end": "2026-07-10"}
    # Revenue: 10 x 2 x $100 = $2,000 before, 10 x 5 x $90 = $4,500 during: +125 %. The rest grew 10 %.
    assert rule["revenue_uplift"] == 1.25
    assert rule["control_revenue_change"] == pytest.approx(0.1)
    assert rule["adjusted_revenue_uplift"] == pytest.approx(2.25 / 1.1 - 1, abs=1e-4)
    # Margin at $60 of cost: $800 before, 50 x $30 = $1,500 during.
    assert (rule["pre_margin_cents"], rule["promo_margin_cents"], rule["margin_change_cents"]) == (80_000, 150_000, 70_000)
    assert rule["promoted_share_of_quantity"] == 1.0
    paint = report.products.row(0, named=True)
    assert (paint["pre_quantity_milli"], paint["promo_quantity_milli"], paint["quantity_uplift"]) == (20_000, 50_000, 1.5)


def test_a_promotion_that_cuts_the_margin_shows_it() -> None:
    rule = measure_promotions("a", promotion_store(cost_of_paint=88), RUN_START + timedelta(days=30)).rules[0]
    # $240 before (20 x $12), $100 during (50 x $2): selling more lost money.
    assert rule["margin_change_cents"] == 10_000 - 24_000


def test_an_unknown_cost_makes_the_margin_unknown_never_zero() -> None:
    rule = measure_promotions("a", promotion_store(cost_of_paint=None), RUN_START + timedelta(days=30)).rules[0]
    assert rule["pre_margin_cents"] is None and rule["margin_change_cents"] is None
    assert rule["revenue_uplift"] == 1.25


def test_a_promotion_without_days_before_it_has_no_baseline() -> None:
    rule = measure_promotions("a", promotion_store(pre_days=3), RUN_START + timedelta(days=30)).rules[0]
    assert rule["status"] == NO_BASELINE


def test_a_promotion_still_running_is_flagged() -> None:
    report = measure_promotions("a", promotion_store(), RUN_START + timedelta(days=10))
    assert report.rules[0]["status"] == RUNNING
    assert measure_promotions("a", promotion_store(), RUN_START + timedelta(days=5)).rules[0]["days"] == 5


def test_without_promotion_data_nothing_is_measured_and_the_report_says_why() -> None:
    sales_only = FrameSalesSource(weekly_demand("a", SOLD))

    report = measure_promotions("a", sales_only, RUN_START)

    assert report.summary["status"] == NO_PROMOTION_DATA
    assert report.summary["expected_table"] == "sale_line_promotion"
    assert "F3-14" in report.summary["message"]
    assert report.rules == [] and report.products.is_empty()


def test_a_business_without_promotions_is_told_so() -> None:
    lines = daily_lines("a", "cement", RUN_START, 5, 10, 20_000)
    source = FramePromotionSource([("a", "cement", "piece", PESO_E6, True, False, MONDAY)], lines)
    assert measure_promotions("a", source, RUN_START + timedelta(days=9)).summary["status"] == NO_PROMOTIONS


def test_promotion_rows_of_another_tenant_stop_the_measurement() -> None:
    class Leaky(FramePromotionSource):
        def promotion_lines(self, tenant_id: str) -> pl.DataFrame:
            return self._lines

    store = promotion_store()
    leaky = Leaky([], list(store.promotion_lines("a").with_columns(tenant_id=pl.lit("b")).iter_rows()))
    with pytest.raises(TenantMismatchError):
        measure_promotions("a", leaky, RUN_START + timedelta(days=30))


def register_database(path: Path, *, with_promotions: bool) -> Path:
    """A register database; with `with_promotions` it has the `sale_line_promotion` table of F3-14 (migration 49)."""
    promotions = (
        """CREATE TABLE sale_line_promotion (sale_line_id TEXT, position INTEGER, tenant_id TEXT, sale_id TEXT,
                                              rule_id TEXT, rule_revision INTEGER, rule_name TEXT,
                                              discount_cents INTEGER);
           INSERT INTO sale_line_promotion VALUES ('l1', 1, 'a', 's1', 'r1', 1, 'Pintura', 100),
                                                  ('l1', 2, 'a', 's1', 'r2', 1, 'Otra', 0),
                                                  ('l2', 1, 'b', 's2', 'r9', 1, 'De otro', 100);"""
        if with_promotions
        else ""
    )
    with sqlite3.connect(path) as connection:
        connection.executescript(
            f"""
            CREATE TABLE sale (id TEXT PRIMARY KEY, tenant_id TEXT, status TEXT, total_cents INTEGER,
                               occurred_at TEXT, resolved_at TEXT, business_at TEXT);
            CREATE TABLE sale_line (id TEXT PRIMARY KEY, tenant_id TEXT, sale_id TEXT, product_id TEXT, unit TEXT,
                                    quantity_milli INTEGER, subtotal_cents INTEGER);
            CREATE TABLE sale_return (id TEXT PRIMARY KEY, tenant_id TEXT, sale_id TEXT, total_cents INTEGER);
            CREATE TABLE sale_return_line (id TEXT PRIMARY KEY, tenant_id TEXT, return_id TEXT, sale_line_id TEXT,
                                           quantity_milli INTEGER);
            CREATE TABLE product (id TEXT PRIMARY KEY, tenant_id TEXT, base_unit TEXT, unit_cost_e6 INTEGER,
                                  is_active INTEGER, is_sample INTEGER);
            CREATE TABLE stock_movement (id TEXT PRIMARY KEY, tenant_id TEXT, product_id TEXT, quantity_milli INTEGER,
                                         unit_cost_e6 INTEGER, occurred_at TEXT);
            CREATE TABLE audit_log (id TEXT PRIMARY KEY, tenant_id TEXT, entity TEXT, entity_id TEXT, action TEXT,
                                    occurred_at TEXT);
            INSERT INTO sale VALUES
                ('s1', 'a', 'completed', 1000, '2026-07-10T18:00:00Z', '2026-07-10T18:00:00Z', NULL),
                ('s2', 'b', 'completed', 1000, '2026-07-10T18:00:00Z', '2026-07-10T18:00:00Z', NULL);
            INSERT INTO sale_line VALUES ('l1', 'a', 's1', 'paint', 'piece', 1000, 900),
                                         ('l2', 'b', 's2', 'paint', 'piece', 1000, 900);
            INSERT INTO product VALUES ('paint', 'a', 'piece', 60000000, 1, 0);
            {promotions}
            """
        )
    return path


def test_the_register_gives_the_first_rule_of_each_line_once_it_records_them(tmp_path: Path) -> None:
    lines = RegisterSqliteSource(register_database(tmp_path / "pos.db", with_promotions=True)).promotion_lines("a")

    assert lines.select("sale_id", "product_id", "revenue_cents", "promotion_rule_id").rows() == [
        ("s1", "paint", 900, "r1")
    ]


def test_a_register_before_promotions_at_checkout_has_no_promotion_data(tmp_path: Path) -> None:
    source = RegisterSqliteSource(register_database(tmp_path / "pos.db", with_promotions=False))

    with pytest.raises(PromotionDataUnavailable):
        source.promotion_lines("a")
    assert measure_promotions("a", source, RUN_START).summary["status"] == NO_PROMOTION_DATA


# The endpoints and the command line


class FakeVerifier:
    def __init__(self, check: CallerCheck) -> None:
        self.result = check

    def check(self, access_token: str) -> CallerCheck:
        return self.result


@pytest.fixture
def artifacts(tmp_path: Path) -> Path:
    publish_forecast(tmp_path, "a", "v1", forecast_document("a", MONDAY + timedelta(weeks=2), {"cement": [12, 8]}))
    return tmp_path


@pytest.fixture
def client(artifacts: Path) -> Iterator[TestClient]:
    app.dependency_overrides[get_outcome_artifacts_root] = lambda: artifacts
    yield TestClient(app)
    app.dependency_overrides.clear()


def ask(client: TestClient, path: str, source: object, check: CallerCheck) -> tuple[int, dict[str, Any]]:
    app.dependency_overrides[get_outcome_source] = lambda: source
    app.dependency_overrides[get_identity_verifier] = lambda: FakeVerifier(check)
    response = client.get(path, headers={"Authorization": "Bearer token"})
    return response.status_code, response.json()


def test_the_forecast_endpoint_scores_the_callers_own_forecasts(client: TestClient) -> None:
    source = FrameSalesSource(weekly_demand("a", SOLD))
    status, body = ask(client, "/outcomes/forecasts?as_of=2026-06-29", source, CallerCheck("owner", "a"))

    assert status == 200
    assert body["summary"]["tenant_id"] == "a" and body["summary"]["wape"] == 0.0
    assert body["versions"][0]["model_version"] == "v1"
    assert ask(client, "/outcomes/forecasts", source, CallerCheck("owner", "b")) == (404, {"detail": "no_forecast"})


def test_the_combo_endpoint_tells_which_pairs_held(client: TestClient) -> None:
    source = combo_store([["hammer", "nails"]] * 8 + [["paint", "brush"]] * 8)
    status, body = ask(client, "/outcomes/combos?suggested_on=2026-07-01&as_of=2026-08-30", source,
                       CallerCheck("owner", "a"))

    assert status == 200
    assert {row["status"] for row in body["pairs"]} == {HELD}
    assert ask(client, "/outcomes/combos?suggested_on=2026-07-01&follow_days=0", source,
               CallerCheck("owner", "a"))[0] == 422


def test_the_promotion_endpoint_is_a_clear_no_op_without_data(client: TestClient) -> None:
    status, body = ask(client, "/outcomes/promotions", FrameSalesSource(weekly_demand("a", SOLD)),
                       CallerCheck("owner", "a"))

    assert status == 200
    assert body["summary"]["status"] == NO_PROMOTION_DATA and body["rules"] == []


def test_the_promotion_endpoint_measures_the_callers_promotions(client: TestClient) -> None:
    status, body = ask(client, "/outcomes/promotions?as_of=2026-08-30", promotion_store(), CallerCheck("owner", "a"))

    assert status == 200
    assert body["rules"][0]["rule_id"] == "r1" and body["products"][0]["product_id"] == "paint"


@pytest.mark.parametrize("path", ["/outcomes/forecasts", "/outcomes/combos?suggested_on=2026-07-01", "/outcomes/promotions"])
def test_the_endpoints_need_an_owner(client: TestClient, path: str) -> None:
    source = combo_store([])
    assert ask(client, path, source, CallerCheck("not_owner", "a"))[0] == 403
    app.dependency_overrides.pop(get_identity_verifier)
    assert client.get(path).status_code in (401, 503)


def test_the_endpoints_fail_closed_without_a_source(monkeypatch: pytest.MonkeyPatch) -> None:
    for name in ("ANALYTICS_SOURCE", "ANALYTICS_REGISTER_DB", "ANALYTICS_FORECAST_DIR"):
        monkeypatch.delenv(name, raising=False)
    app.dependency_overrides[get_identity_verifier] = lambda: FakeVerifier(CallerCheck("owner", "a"))
    try:
        response = TestClient(app).get("/outcomes/promotions", headers={"Authorization": "Bearer token"})
        assert (response.status_code, response.json()) == (503, {"detail": "outcomes_not_configured"})
    finally:
        app.dependency_overrides.clear()


def test_the_command_line_measures_promotions_and_forecasts(
    tmp_path: Path, artifacts: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    database = register_database(tmp_path / "pos.db", with_promotions=True)
    assert cli_main(["promotions", "--tenant", "a", "--source", str(database), "--as-of", "2026-08-01"]) == 0
    body = json.loads(capsys.readouterr().out)
    # One sale under r1 on its first day: no days before it to compare with.
    assert body["rules"][0]["status"] == NO_BASELINE

    assert cli_main(["forecasts", "--tenant", "a", "--source", str(database), "--artifacts", str(artifacts)]) == 0
    assert json.loads(capsys.readouterr().out)["summary"]["scored_versions"] == 1

    assert cli_main(["forecasts", "--tenant", "zz", "--source", str(database), "--artifacts", str(artifacts)]) == 2
