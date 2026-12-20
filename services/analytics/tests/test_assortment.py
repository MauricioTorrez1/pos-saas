"""Tests of ABC, XYZ, turnover (F5-11) and slow movers (F5-03), ADR 0116. Every product and sale here is invented."""

import json
import sqlite3
from collections.abc import Iterator
from datetime import date, timedelta
from pathlib import Path

import polars as pl
import pytest
from fastapi.testclient import TestClient

from pos_analytics.assortment.abc import AbcConfig, build_abc_report, classify_abc
from pos_analytics.assortment.api import REGISTER_DB_VARIABLE
from pos_analytics.assortment.cli import main as cli_main
from pos_analytics.assortment.inputs import FrameInventorySource
from pos_analytics.assortment.ledger import format_milli
from pos_analytics.assortment.slow_movers import SlowMoverConfig, build_slow_mover_report
from pos_analytics.forecast.series import TenantMismatchError
from pos_analytics.forecast.sources import MOVEMENT_SCHEMA, PRODUCT_SCHEMA, SOLD_SCHEMA, RegisterSqliteSource
from pos_analytics.main import app
from pos_analytics.owner_auth import CallerCheck, get_identity_verifier

AS_OF = date(2026, 7, 6)  # a Monday, so the window ends on a complete week
LONG_AGO = AS_OF - timedelta(days=400)
PESO_E6 = 1_000_000
UNIT_MILLI = 1000


def product(
    tenant_id: str,
    product_id: str,
    cost_pesos: int | None = 10,
    *,
    active: bool = True,
    sample: bool = False,
    created: date | None = None,
) -> tuple[object, ...]:
    """A catalog row; the cost is whole pesos or unknown."""
    cost = None if cost_pesos is None else cost_pesos * PESO_E6
    return (tenant_id, product_id, "piece", cost, active, sample, created)


def frames(
    products: list[tuple[object, ...]],
    movements: list[tuple[object, ...]] = (),  # type: ignore[assignment]
    sold: list[tuple[object, ...]] = (),  # type: ignore[assignment]
) -> FrameInventorySource:
    """A source over rows given as tuples: movements `(tenant, product, day, milli)`, sales `(tenant, product, day, milli, cents)`."""
    sold_rows = [(tenant, product_id, "piece", day, milli, cents) for tenant, product_id, day, milli, cents in sold]
    return FrameInventorySource(
        pl.DataFrame(products, schema=PRODUCT_SCHEMA, orient="row"),
        pl.DataFrame(list(movements), schema=MOVEMENT_SCHEMA, orient="row"),
        pl.DataFrame(sold_rows, schema=SOLD_SCHEMA, orient="row"),
    )


def profit_source(tenant_id: str, profits: dict[str, int]) -> FrameInventorySource:
    """Products that each sold one unit at cost 10 pesos with the given gross profit in pesos."""
    day = AS_OF - timedelta(days=3)
    return frames(
        [product(tenant_id, product_id) for product_id in profits],
        [(tenant_id, product_id, LONG_AGO, 5 * UNIT_MILLI) for product_id in profits],
        [(tenant_id, product_id, day, UNIT_MILLI, (10 + profit) * 100) for product_id, profit in profits.items()],
    )


def classes(report_products: pl.DataFrame) -> dict[str, str | None]:
    """Map each product to its ABC class."""
    return dict(zip(report_products["product_id"], report_products["abc_class"], strict=True))


# ABC


def test_the_product_that_crosses_80_percent_is_still_a_and_one_starting_at_80_is_b() -> None:
    report = build_abc_report("t", profit_source("t", {"p1": 50, "p2": 30, "p3": 15, "p4": 5}), AS_OF)

    assert classes(report.products) == {"p1": "A", "p2": "A", "p3": "B", "p4": "C"}
    assert report.summary["abc"]["A"] == {"products": 2, "metric_cents": 8000}  # type: ignore[index]


def test_a_tie_on_the_boundary_is_never_split() -> None:
    report = build_abc_report("t", profit_source("t", {"big": 60, "w": 10, "x": 10, "y": 10, "z": 10}), AS_OF)

    assert set(classes(report.products).values()) == {"A"}


def test_custom_thresholds_move_the_boundaries() -> None:
    config = AbcConfig(a_share_bp=5000, b_share_bp=8000)
    report = build_abc_report("t", profit_source("t", {"p1": 50, "p2": 30, "p3": 20}), AS_OF, config)

    assert classes(report.products) == {"p1": "A", "p2": "B", "p3": "C"}


def test_classify_abc_puts_everything_in_c_when_nothing_contributes() -> None:
    frame = pl.DataFrame({"product_id": ["a", "b"], "gross_profit_cents": [0, -500]})

    assert classify_abc(frame, "gross_profit_cents", 8000, 9500)["abc_class"].to_list() == ["C", "C"]


def test_a_product_with_stock_and_no_sales_is_c_and_flagged() -> None:
    tenant = "t"
    source = frames(
        [product(tenant, "seller"), product(tenant, "idle")],
        [(tenant, "seller", LONG_AGO, 10 * UNIT_MILLI), (tenant, "idle", LONG_AGO, 4 * UNIT_MILLI)],
        [(tenant, "seller", AS_OF - timedelta(days=2), UNIT_MILLI, 2000)],
    )
    rows = build_abc_report(tenant, source, AS_OF).products.filter(pl.col("product_id") == "idle").row(0, named=True)

    assert rows["abc_class"] == "C"
    assert "no_sales" in rows["flags"]
    assert rows["turnover"] == 0.0
    assert rows["days_of_inventory"] is None


def test_a_product_without_cost_is_flagged_not_given_margin_zero() -> None:
    tenant = "t"
    day = AS_OF - timedelta(days=5)
    source = frames(
        [product(tenant, "costed"), product(tenant, "uncosted", cost_pesos=None)],
        [(tenant, "costed", LONG_AGO, 5000), (tenant, "uncosted", LONG_AGO, 5000)],
        [(tenant, "costed", day, UNIT_MILLI, 1500), (tenant, "uncosted", day, UNIT_MILLI, 3000)],
    )
    report = build_abc_report(tenant, source, AS_OF)
    uncosted = report.products.filter(pl.col("product_id") == "uncosted").row(0, named=True)

    assert uncosted["abc_class"] is None
    assert uncosted["gross_profit_cents"] is None
    assert uncosted["cogs_cents"] is None
    assert uncosted["flags"] == ["missing_cost"]
    assert report.summary["abc"]["unclassified"] == 1  # type: ignore[index]
    assert report.summary["cost_coverage"]["revenue_without_cost_cents"] == 3000  # type: ignore[index]
    by_revenue = build_abc_report(tenant, source, AS_OF, AbcConfig(metric="revenue")).products
    assert classes(by_revenue)["uncosted"] == "A"


# Turnover


def test_turnover_is_cost_of_goods_sold_over_average_inventory() -> None:
    tenant = "t"
    source = frames(
        [product(tenant, "drill", cost_pesos=10)],
        [(tenant, "drill", LONG_AGO, 10 * UNIT_MILLI)],
        [(tenant, "drill", AS_OF - timedelta(days=1), 5 * UNIT_MILLI, 7500)],
    )
    report = build_abc_report(tenant, source, AS_OF, AbcConfig(days=30))
    row = report.products.row(0, named=True)

    assert row["cogs_cents"] == 5000
    assert row["average_inventory_cents"] == 10000
    assert row["turnover"] == 0.5
    assert row["days_of_inventory"] == 60.0
    assert report.summary["turnover"]["turnover"] == 0.5  # type: ignore[index]


def test_average_inventory_follows_the_days_each_movement_was_on_hand() -> None:
    tenant = "t"
    source = frames(
        [product(tenant, "saw", cost_pesos=1)],
        [(tenant, "saw", LONG_AGO, 1000), (tenant, "saw", AS_OF - timedelta(days=5), 2000)],
        [(tenant, "saw", AS_OF - timedelta(days=1), 1000, 300)],
    )
    row = build_abc_report(tenant, source, AS_OF, AbcConfig(days=10)).products.row(0, named=True)

    # 1 unit for 10 days plus 2 more for the last 5: an average of 2 units at 1 peso.
    assert row["average_inventory_cents"] == 200


def test_turnover_with_zero_average_inventory_is_null_not_infinite() -> None:
    tenant = "t"
    source = frames(
        [product(tenant, "made_to_order")],
        [],
        [(tenant, "made_to_order", AS_OF - timedelta(days=2), UNIT_MILLI, 2000)],
    )
    report = build_abc_report(tenant, source, AS_OF)
    row = report.products.row(0, named=True)

    assert row["average_inventory_cents"] == 0
    assert row["turnover"] is None
    assert row["days_of_inventory"] is None
    assert report.summary["turnover"]["turnover"] is None  # type: ignore[index]


def test_the_window_never_starts_before_the_tenants_history() -> None:
    tenant = "t"
    start = AS_OF - timedelta(days=20)
    source = frames([product(tenant, "p")], [(tenant, "p", start, 1000)], [(tenant, "p", AS_OF - timedelta(days=1), 500, 100)])

    window = build_abc_report(tenant, source, AS_OF, AbcConfig(days=90)).summary["window"]

    assert window == {"start": start.isoformat(), "end": (AS_OF - timedelta(days=1)).isoformat(), "days": 20}


def test_a_tenant_without_history_is_an_error() -> None:
    with pytest.raises(ValueError, match="no history"):
        build_abc_report("t", frames([product("t", "p")]), AS_OF)


# XYZ


def weekly_sales(tenant_id: str, product_id: str, weekly_units: list[int]) -> list[tuple[object, ...]]:
    """One sale on the Tuesday of each of the last weeks before `AS_OF`."""
    first_monday = AS_OF - timedelta(weeks=len(weekly_units))
    return [
        (tenant_id, product_id, first_monday + timedelta(weeks=week, days=1), units * UNIT_MILLI, units * 2000)
        for week, units in enumerate(weekly_units)
        if units > 0
    ]


def test_xyz_follows_the_variability_of_weekly_sales() -> None:
    tenant = "t"
    source = frames(
        [product(tenant, name) for name in ("steady", "wavy", "lumpy")],
        [(tenant, name, LONG_AGO, 100 * UNIT_MILLI) for name in ("steady", "wavy", "lumpy")],
        weekly_sales(tenant, "steady", [10] * 8)
        + weekly_sales(tenant, "wavy", [2, 14, 2, 14, 2, 14, 2, 14])
        + weekly_sales(tenant, "lumpy", [0, 0, 0, 40, 0, 0, 0, 0]),
    )
    report = build_abc_report(tenant, source, AS_OF, AbcConfig(days=56))
    xyz = dict(zip(report.products["product_id"], report.products["xyz_class"], strict=True))

    assert xyz == {"steady": "X", "wavy": "Y", "lumpy": "Z"}
    assert report.summary["xyz"]["weeks"] == 8  # type: ignore[index]


def test_xyz_waits_for_enough_complete_weeks() -> None:
    tenant = "t"
    source = frames([product(tenant, "p")], [(tenant, "p", LONG_AGO, 9000)], weekly_sales(tenant, "p", [3, 3, 3]))

    report = build_abc_report(tenant, source, AS_OF, AbcConfig(days=21))

    assert report.summary["xyz"]["insufficient_history"] is True  # type: ignore[index]
    assert report.products["xyz_class"].to_list() == [None]


@pytest.mark.parametrize(
    "config",
    [{"a_share_bp": 9500, "b_share_bp": 8000}, {"x_max_cv": 1.0, "y_max_cv": 0.5}, {"days": 0}, {"metric": "volume"}],
)
def test_impossible_thresholds_are_refused(config: dict[str, object]) -> None:
    with pytest.raises(ValueError):
        AbcConfig(**config)  # type: ignore[arg-type]


# Slow movers


def slow_store(tenant_id: str) -> FrameInventorySource:
    """A store with one product of each kind the slow-mover rules tell apart."""
    days_ago = lambda days: AS_OF - timedelta(days=days)  # noqa: E731
    return frames(
        [
            product(tenant_id, "never_sold", cost_pesos=20),
            product(tenant_id, "quiet_70", cost_pesos=100),
            product(tenant_id, "quiet_200", cost_pesos=5),
            product(tenant_id, "recent_sale"),
            product(tenant_id, "new_arrival", created=days_ago(30)),
            product(tenant_id, "given_up", active=False),
            product(tenant_id, "display", sample=True),
            product(tenant_id, "no_cost", cost_pesos=None),
            product(tenant_id, "sold_out"),
        ],
        [
            (tenant_id, "never_sold", days_ago(100), 3 * UNIT_MILLI),
            (tenant_id, "quiet_70", days_ago(300), 2 * UNIT_MILLI),
            (tenant_id, "quiet_200", days_ago(300), 1500),
            (tenant_id, "recent_sale", days_ago(300), 5 * UNIT_MILLI),
            (tenant_id, "new_arrival", days_ago(30), 9 * UNIT_MILLI),
            (tenant_id, "given_up", days_ago(300), 9 * UNIT_MILLI),
            (tenant_id, "display", days_ago(300), UNIT_MILLI),
            (tenant_id, "no_cost", days_ago(300), 7 * UNIT_MILLI),
            (tenant_id, "sold_out", days_ago(300), UNIT_MILLI),
            (tenant_id, "sold_out", days_ago(250), -UNIT_MILLI),
        ],
        [
            (tenant_id, "quiet_70", days_ago(70), UNIT_MILLI, 15000),
            (tenant_id, "quiet_200", days_ago(200), 500, 400),
            (tenant_id, "recent_sale", days_ago(10), UNIT_MILLI, 1500),
            (tenant_id, "sold_out", days_ago(250), UNIT_MILLI, 1500),
        ],
    )


def test_slow_movers_are_ranked_by_money_tied_up_with_their_reason_and_figures() -> None:
    report = build_slow_mover_report("t", slow_store("t"), AS_OF)
    rows = {row["product_id"]: row for row in report.products.iter_rows(named=True)}

    assert report.products["product_id"].to_list() == ["quiet_70", "never_sold", "quiet_200", "no_cost"]
    assert (rows["quiet_70"]["reason_code"], rows["quiet_70"]["window_days"], rows["quiet_70"]["tied_up_cents"]) == (
        "no_sale_in_window", 60, 20000,
    )
    assert rows["quiet_70"]["days_since_last_sale"] == 70
    assert rows["quiet_70"]["last_sale_day"] == AS_OF - timedelta(days=70)
    assert (rows["never_sold"]["reason_code"], rows["never_sold"]["window_days"], rows["never_sold"]["tied_up_cents"]) == (
        "never_sold", 90, 6000,
    )
    assert rows["never_sold"]["days_known"] == 100
    assert (rows["quiet_200"]["window_days"], rows["quiet_200"]["stock_milli"], rows["quiet_200"]["tied_up_cents"]) == (
        180, 1500, 750,
    )


def test_a_slow_mover_without_cost_is_listed_last_with_no_amount() -> None:
    row = build_slow_mover_report("t", slow_store("t"), AS_OF).products.row(-1, named=True)

    assert row["product_id"] == "no_cost"
    assert row["tied_up_cents"] is None
    assert row["flags"] == ["missing_cost"]


def test_new_discontinued_sample_and_sold_out_products_are_left_out() -> None:
    report = build_slow_mover_report("t", slow_store("t"), AS_OF)

    listed = set(report.products["product_id"])
    assert listed.isdisjoint({"recent_sale", "new_arrival", "given_up", "display", "sold_out"})
    assert report.summary["excluded"] == {"too_new": 1, "discontinued": 1}


def test_windows_are_configurable_and_totals_add_up() -> None:
    report = build_slow_mover_report("t", slow_store("t"), AS_OF, SlowMoverConfig((30, 75)))

    assert report.summary["windows"] == {
        "30": {"products": 2, "tied_up_cents": 29000},
        "75": {"products": 3, "tied_up_cents": 6750},
    }
    assert report.summary["excluded"]["too_new"] == 0  # type: ignore[index]


def test_a_store_younger_than_the_window_has_no_slow_movers_yet() -> None:
    tenant = "t"
    start = AS_OF - timedelta(days=40)
    source = frames([product(tenant, "p")], [(tenant, "p", start, 5000)], [])

    report = build_slow_mover_report(tenant, source, AS_OF)

    assert report.products.is_empty()
    assert report.summary["history_days"] == 40
    assert report.summary["excluded"]["too_new"] == 1  # type: ignore[index]


@pytest.mark.parametrize("windows", [(), (0, 30), (-5,)])
def test_invalid_windows_are_refused(windows: tuple[int, ...]) -> None:
    with pytest.raises(ValueError):
        SlowMoverConfig(windows)


# Tenant isolation


def two_tenant_source() -> FrameInventorySource:
    """Two businesses in one source; `b` has the bigger numbers, so any leak would change `a`'s classes."""
    a, b = slow_store("a"), slow_store("b")
    extra_b = profit_source("b", {"b-giant": 10_000})
    return FrameInventorySource(
        pl.concat([a.products("a"), b.products("b"), extra_b.products("b")]),
        pl.concat([a.stock_movements("a"), b.stock_movements("b"), extra_b.stock_movements("b")]),
        pl.concat([a.sold_lines("a"), b.sold_lines("b"), extra_b.sold_lines("b")]),
    )


def test_each_tenant_sees_only_its_own_products() -> None:
    source = two_tenant_source()

    abc_a = build_abc_report("a", source, AS_OF)
    slow_a = build_slow_mover_report("a", source, AS_OF)

    assert "b-giant" not in set(abc_a.products["product_id"])
    assert abc_a.products.height == build_abc_report("a", slow_store("a"), AS_OF).products.height
    assert slow_a.summary["tied_up_cents"] == build_slow_mover_report("a", slow_store("a"), AS_OF).summary["tied_up_cents"]
    assert abc_a.summary["tenant_id"] == "a"


class LeakySource(FrameInventorySource):
    """A broken source that returns every tenant's ledger."""

    def stock_movements(self, tenant_id: str) -> pl.DataFrame:
        return self._movements


def test_rows_of_another_tenant_stop_the_analysis() -> None:
    good = two_tenant_source()
    leaky = LeakySource(good.products("a"), pl.concat([good.stock_movements("a"), good.stock_movements("b")]), good.sold_lines("a"))

    with pytest.raises(TenantMismatchError):
        build_abc_report("a", leaky, AS_OF)
    with pytest.raises(TenantMismatchError):
        build_slow_mover_report("a", leaky, AS_OF)


# Register database


def register_database(path: Path) -> Path:
    """A register database with the columns the inventory source reads, as in `migrations.ts`."""
    with sqlite3.connect(path) as connection:
        connection.executescript(
            """
            CREATE TABLE product (local_rowid INTEGER PRIMARY KEY, id TEXT UNIQUE, tenant_id TEXT, name TEXT, base_unit TEXT,
                                  is_sample INTEGER DEFAULT 0, is_active INTEGER DEFAULT 1, unit_cost_e6 INTEGER);
            CREATE TABLE stock_movement (id TEXT PRIMARY KEY, tenant_id TEXT, product_id TEXT, type TEXT, quantity_milli INTEGER,
                                         unit_cost_e6 INTEGER, source TEXT, source_id TEXT, occurred_at TEXT);
            CREATE TABLE audit_log (id TEXT PRIMARY KEY, tenant_id TEXT, user_id TEXT, action TEXT, entity TEXT,
                                    entity_id TEXT, detail TEXT, occurred_at TEXT);
            CREATE TABLE sale (id TEXT PRIMARY KEY, tenant_id TEXT, status TEXT, total_cents INTEGER,
                               occurred_at TEXT, resolved_at TEXT, business_at TEXT);
            CREATE TABLE sale_line (id TEXT PRIMARY KEY, tenant_id TEXT, sale_id TEXT, product_id TEXT, unit TEXT,
                                    quantity_milli INTEGER, subtotal_cents INTEGER);
            CREATE TABLE sale_return (id TEXT PRIMARY KEY, tenant_id TEXT, sale_id TEXT, total_cents INTEGER);
            CREATE TABLE sale_return_line (id TEXT PRIMARY KEY, tenant_id TEXT, return_id TEXT, sale_line_id TEXT,
                                           quantity_milli INTEGER);

            INSERT INTO product (id, tenant_id, name, base_unit, unit_cost_e6) VALUES
                ('typed', 'a', 'Taladro', 'piece', 50000000),
                ('ledger', 'a', 'Cable', 'meter', NULL),
                ('blind', 'a', 'Clavo', 'kilogram', NULL),
                ('other', 'b', 'Sierra', 'piece', 1000000);
            INSERT INTO stock_movement VALUES
                ('m1', 'a', 'typed', 'opening_balance', 4000, 40000000, 'import', 'i1', '2026-01-10T18:00:00.000Z'),
                ('m2', 'a', 'ledger', 'opening_balance', 100000, 3000000, 'import', 'i2', '2026-01-10T18:00:00.000Z'),
                ('m3', 'a', 'ledger', 'purchase', 50000, 3500000, 'purchase_receipt', 'r1', '2026-02-01T18:00:00.000Z'),
                ('m4', 'a', 'blind', 'opening_balance', 2000, NULL, 'import', 'i3', '2026-01-10T18:00:00.000Z'),
                ('m5', 'a', 'typed', 'sale', -2000, NULL, 'sale_line', 's1-1', '2026-03-03T02:00:00.000Z'),
                ('m6', 'b', 'other', 'opening_balance', 9000, 1000000, 'import', 'i4', '2026-01-10T18:00:00.000Z');
            INSERT INTO audit_log VALUES
                ('a1', 'a', 'owner', 'product.create', 'product', 'blind', '', '2026-01-05T20:00:00.000Z');
            INSERT INTO sale VALUES
                ('s1', 'a', 'completed', 23200, '2026-03-03T02:00:00.000Z', '2026-03-03T02:00:00.000Z', NULL),
                ('s2', 'b', 'completed', 5000, '2026-03-04T18:00:00.000Z', '2026-03-04T18:00:00.000Z', NULL);
            INSERT INTO sale_line VALUES
                ('s1-1', 'a', 's1', 'typed', 'piece', 2000, 20000),
                ('s2-1', 'b', 's2', 'other', 'piece', 1000, 5000);
            INSERT INTO sale_return VALUES ('r-s1', 'a', 's1', 11600);
            INSERT INTO sale_return_line VALUES ('rl-s1', 'a', 'r-s1', 's1-1', 1000);
            """
        )
    return path


def test_the_register_source_resolves_costs_stock_and_net_revenue_for_one_tenant(tmp_path: Path) -> None:
    source = RegisterSqliteSource(register_database(tmp_path / "pos.db"))

    products = {row["product_id"]: row for row in source.products("a").iter_rows(named=True)}
    sold = source.sold_lines("a").row(0, named=True)
    movements = source.stock_movements("a")

    assert set(products) == {"typed", "ledger", "blind"}
    assert products["typed"]["unit_cost_e6"] == 50_000_000  # the cost the owner typed wins
    assert products["ledger"]["unit_cost_e6"] == 3_500_000  # else the last cost of the ledger
    assert products["blind"]["unit_cost_e6"] is None  # never zero
    assert products["blind"]["created_day"] == date(2026, 1, 5)
    assert (sold["day"], sold["quantity_milli"], sold["revenue_cents"]) == (date(2026, 3, 2), 1000, 10000)
    assert movements.filter(pl.col("product_id") == "typed")["quantity_milli"].sum() == 2000
    assert set(source.products("b")["product_id"]) == {"other"}


def test_the_command_line_prints_both_analyses(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    path = str(register_database(tmp_path / "pos.db"))

    assert cli_main(["abc", "--tenant", "a", "--source", path, "--as-of", "2026-03-10", "--metric", "revenue"]) == 0
    abc = json.loads(capsys.readouterr().out)
    assert cli_main(["slow-movers", "--tenant", "a", "--source", path, "--as-of", "2026-05-15", "--windows", "60,90"]) == 0
    slow = json.loads(capsys.readouterr().out)

    assert abc["summary"]["abc"]["A"]["products"] == 1
    assert {row["product_id"] for row in abc["products"]} == {"typed", "ledger", "blind"}
    assert [row["product_id"] for row in slow["products"]] == ["ledger", "typed", "blind"]
    assert slow["products"][0]["stock"] == "150.000"
    assert slow["products"][0]["reason_code"] == "never_sold"


def test_the_command_line_rejects_a_missing_database(tmp_path: Path) -> None:
    assert cli_main(["abc", "--tenant", "a", "--source", str(tmp_path / "missing.db")]) == 2


def test_quantities_keep_three_decimals_and_their_sign() -> None:
    assert (format_milli(12500), format_milli(-250), format_milli(0)) == ("12.500", "-0.250", "0.000")


# Endpoints


class FakeVerifier:
    def __init__(self, check: CallerCheck) -> None:
        self.result = check

    def check(self, access_token: str) -> CallerCheck:
        return self.result


@pytest.fixture
def register_env(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[Path]:
    path = register_database(tmp_path / "pos.db")
    monkeypatch.setenv(REGISTER_DB_VARIABLE, str(path))
    yield path
    app.dependency_overrides.clear()


def ask(path: str, check: CallerCheck) -> tuple[int, dict[str, object]]:
    app.dependency_overrides[get_identity_verifier] = lambda: FakeVerifier(check)
    response = TestClient(app).get(path, headers={"Authorization": "Bearer token"})
    return response.status_code, response.json()


def test_the_endpoints_answer_only_with_the_callers_business(register_env: Path) -> None:
    status_a, abc_a = ask("/abc-classification?as_of=2026-03-10&metric=revenue", CallerCheck("owner", "a"))
    status_b, slow_b = ask("/slow-movers?as_of=2026-05-15&windows=60", CallerCheck("owner", "b"))

    assert status_a == 200 and status_b == 200
    assert {row["product_id"] for row in abc_a["products"]} == {"typed", "ledger", "blind"}  # type: ignore[union-attr]
    assert [row["product_id"] for row in slow_b["products"]] == ["other"]  # type: ignore[union-attr]
    assert slow_b["summary"]["tenant_id"] == "b"  # type: ignore[index]


def test_the_endpoints_are_for_owners_only(register_env: Path) -> None:
    assert ask("/slow-movers", CallerCheck("not_owner", "a"))[0] == 403
    assert TestClient(app).get("/abc-classification").status_code == 401


def test_a_business_with_no_history_gets_404(register_env: Path) -> None:
    assert ask("/abc-classification", CallerCheck("owner", "nobody")) == (404, {"detail": "no_history"})


def test_the_endpoints_fail_closed_without_a_source(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv(REGISTER_DB_VARIABLE, raising=False)
    try:
        assert ask("/slow-movers", CallerCheck("owner", "a")) == (503, {"detail": "assortment_not_configured"})
    finally:
        app.dependency_overrides.clear()
