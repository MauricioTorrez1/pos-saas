"""Tests of products bought together (F5-04) and the minimum-margin filter (F5-06), ADR 0134.

Every product, ticket and price here is invented.
"""

import json
import random
import sqlite3
from collections.abc import Iterator
from datetime import date, timedelta
from pathlib import Path

import polars as pl
import pytest
from fastapi.testclient import TestClient

from pos_analytics.assortment.cli import main as cli_main
from pos_analytics.baskets.api import SOURCE_VARIABLE, get_basket_source
from pos_analytics.baskets.margin import MarginStatus, check_margin, margin_basis_points
from pos_analytics.baskets.report import ComboConfig, build_combo_report
from pos_analytics.baskets.rules import RuleConfig, mine_pair_rules
from pos_analytics.forecast.mart_source import DbtMartSource
from pos_analytics.forecast.series import TenantMismatchError
from pos_analytics.forecast.sources import BASKET_SCHEMA, PRODUCT_SCHEMA, RegisterSqliteSource, SourceError
from pos_analytics.main import app
from pos_analytics.owner_auth import CallerCheck, get_identity_verifier

AS_OF = date(2026, 7, 1)
DAY = AS_OF - timedelta(days=10)
PESO_E6 = 1_000_000
UNIT_MILLI = 1_000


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


def product(tenant: str, product_id: str, cost_pesos: int | None, *, active: bool = True) -> tuple[object, ...]:
    """A catalog row whose cost is whole pesos or unknown."""
    cost = None if cost_pesos is None else cost_pesos * PESO_E6
    return (tenant, product_id, "piece", cost, active, False, None)


def tickets(tenant: str, baskets: list[list[str]], prices: dict[str, int], day: date = DAY) -> list[tuple[object, ...]]:
    """One line of one unit per product of each basket, charged at its price in pesos before VAT."""
    return [
        (tenant, f"{tenant}-sale-{number}", product_id, "piece", day, UNIT_MILLI, prices[product_id] * 100)
        for number, basket in enumerate(baskets)
        for product_id in basket
    ]


def lines_frame(baskets: list[list[str]]) -> pl.DataFrame:
    """Ticket lines of one tenant with only what the rules read."""
    rows = [(f"s{number}", product_id) for number, basket in enumerate(baskets) for product_id in basket]
    return pl.DataFrame(rows, schema={"sale_id": pl.String, "product_id": pl.String}, orient="row")


# Support, confidence and lift


def test_the_measures_of_a_pair_are_the_textbook_ones() -> None:
    # 10 tickets: hammer in 5, nails in 4, both in 4.
    baskets = [["hammer", "nails"]] * 4 + [["hammer"]] + [["glue"]] * 5
    rules = mine_pair_rules(lines_frame(baskets), RuleConfig(min_baskets_together=2, min_lift=1.0, min_confidence=0.0))

    row = rules.pairs.row(0, named=True)
    assert (row["product_a"], row["product_b"]) == ("hammer", "nails")
    assert row["baskets_together"] == 4
    assert row["support"] == 0.4
    assert row["confidence_a_to_b"] == 0.8  # 4 of the 5 tickets with a hammer
    assert row["confidence_b_to_a"] == 1.0  # every ticket with nails
    assert row["lift"] == 2.0  # 0.4 / (0.5 * 0.4)
    assert (rules.baskets, rules.multi_product_baskets) == (10, 4)


def test_a_known_association_stands_out_among_random_baskets() -> None:
    generator = random.Random(20261224)
    others = [f"p{number}" for number in range(30)]
    baskets = []
    for _ in range(400):
        basket = set(generator.sample(others, generator.randint(1, 3)))
        if generator.random() < 0.15:
            basket |= {"pipe", "teflon"}
        baskets.append(sorted(basket))

    rules = mine_pair_rules(lines_frame(baskets), RuleConfig())

    top = rules.pairs.row(0, named=True)
    assert (top["product_a"], top["product_b"]) == ("pipe", "teflon")
    assert top["lift"] > 5


def test_a_pair_seen_in_too_few_tickets_is_noise() -> None:
    baskets = [["drill", "bit"]] * 4 + [["glue"]] * 20
    assert mine_pair_rules(lines_frame(baskets), RuleConfig(min_baskets_together=5)).pairs.is_empty()
    assert mine_pair_rules(lines_frame(baskets), RuleConfig(min_baskets_together=4)).pairs.height == 1


def test_popular_products_that_meet_by_chance_have_no_lift() -> None:
    # Bags go in every ticket: support is high, but the pair is no more frequent than chance.
    baskets = [["bag", "screws"]] * 10 + [["bag", "paint"]] * 10 + [["bag"]] * 10
    rules = mine_pair_rules(lines_frame(baskets), RuleConfig(min_baskets_together=2))
    assert rules.pairs.is_empty()


def test_the_same_product_twice_in_a_ticket_counts_once() -> None:
    baskets = [["tape", "tape", "cutter"]] * 5
    row = mine_pair_rules(lines_frame(baskets), RuleConfig(min_lift=1.0)).pairs.row(0, named=True)
    assert row["baskets_together"] == 5 and row["baskets_a"] == 5


@pytest.mark.parametrize(
    "arguments", [{"days": 0}, {"min_baskets_together": 1}, {"min_confidence": 1.5}, {"min_lift": 0.9}]
)
def test_thresholds_that_make_no_sense_are_refused(arguments: dict[str, float]) -> None:
    with pytest.raises(ValueError):
        RuleConfig(**arguments)  # type: ignore[arg-type]


# The minimum-margin filter (F5-06)


def test_the_exact_limit_respects_the_minimum_and_one_cent_less_does_not() -> None:
    # Cost 80 pesos and a minimum of 20 %: the lowest price is exactly 100 pesos.
    at_limit = check_margin(10_000, 8_000, 2_000)
    below = check_margin(9_999, 8_000, 2_000)

    assert (at_limit.status, at_limit.margin_bp, at_limit.max_discount_cents) == (MarginStatus.OK, 2_000, 0)
    assert below.status is MarginStatus.BELOW_MINIMUM and below.max_discount_cents == 0


def test_the_room_for_a_discount_never_breaks_the_minimum() -> None:
    check = check_margin(15_000, 8_000, 2_000)

    assert (check.min_price_cents, check.max_discount_cents, check.max_discount_bp) == (10_000, 5_000, 3_333)
    assert margin_basis_points(check.min_price_cents, 8_000) >= 2_000  # type: ignore[operator, arg-type]


def test_the_lowest_price_rounds_up_to_the_cent() -> None:
    # 1 peso of cost at 30 %: 142.857... cents, so 143.
    check = check_margin(200, 100, 3_000)
    assert check.min_price_cents == 143
    assert margin_basis_points(143, 100) >= 3_000  # type: ignore[operator]


def test_without_a_cost_the_margin_is_unknown_never_zero() -> None:
    check = check_margin(10_000, None, 2_000)
    assert (check.status, check.margin_bp, check.min_price_cents, check.max_discount_cents) == (
        MarginStatus.UNKNOWN_COST, None, None, 0
    )


@pytest.mark.parametrize("minimum", [-1, 9_001])
def test_a_minimum_margin_out_of_range_is_refused(minimum: int) -> None:
    with pytest.raises(ValueError):
        check_margin(100, 50, minimum)


# The report


def store() -> FrameBasketSource:
    """Hammer and nails sell together with room; tile and grout together below the margin; pipe and tape without cost."""
    prices = {"hammer": 150, "nails": 50, "tile": 100, "grout": 100, "pipe": 80, "tape": 20, "glue": 30}
    baskets = (
        [["hammer", "nails"]] * 6 + [["tile", "grout"]] * 6 + [["pipe", "tape"]] * 6 + [["glue"]] * 12
    )
    catalog = [
        product("a", "hammer", 90), product("a", "nails", 20), product("a", "tile", 95), product("a", "grout", 95),
        product("a", "pipe", 40), product("a", "tape", None), product("a", "glue", 10),
    ]
    other = [product("b", "hammer", 1), product("b", "nails", 1)]
    return FrameBasketSource(
        catalog + other, tickets("a", baskets, prices) + tickets("b", [["hammer", "nails"]] * 9, prices)
    )


def combo_pairs(report_combos: pl.DataFrame) -> list[tuple[str, str]]:
    return list(zip(report_combos["product_a"], report_combos["product_b"], strict=True))


def test_only_combos_that_keep_the_minimum_margin_are_proposed() -> None:
    report = build_combo_report("a", store(), AS_OF, ComboConfig(min_margin_bp=2_000))

    assert combo_pairs(report.combos) == [("hammer", "nails")]
    row = report.combos.row(0, named=True)
    # 200 pesos of price, 110 of cost: 45 % of margin; at least 137.50 pesos keeps 20 %.
    assert (row["combo_price_cents"], row["combo_cost_cents"], row["margin_bp"]) == (20_000, 11_000, 4_500)
    assert (row["min_price_cents"], row["max_discount_cents"], row["margin_status"]) == (13_750, 6_250, "ok")
    assert report.summary["left_out"] == {"below_minimum": 1, "unknown_cost": 1}


def test_combos_with_an_unknown_cost_can_be_listed_flagged() -> None:
    report = build_combo_report("a", store(), AS_OF, ComboConfig(min_margin_bp=2_000, include_unknown_cost=True))

    flagged = report.combos.filter(pl.col("margin_status") == "unknown_cost")
    assert combo_pairs(flagged) == [("pipe", "tape")]
    assert flagged["combo_cost_cents"].to_list() == [None] and flagged["max_discount_cents"].to_list() == [0]
    assert report.summary["flagged_unknown_cost"] == 1


def test_each_business_gets_its_own_rules() -> None:
    report = build_combo_report("b", store(), AS_OF, ComboConfig())

    assert report.summary["baskets"] == 9
    assert combo_pairs(report.combos) == []  # every ticket holds both: no lift above chance


def test_the_report_is_the_same_on_every_run() -> None:
    first = build_combo_report("a", store(), AS_OF, ComboConfig(include_unknown_cost=True))
    second = build_combo_report("a", store(), AS_OF, ComboConfig(include_unknown_cost=True))
    assert first.combos.equals(second.combos) and first.summary == second.summary


def test_inactive_products_are_never_proposed() -> None:
    source = store()
    source._products = source._products.with_columns(  # noqa: SLF001 - a test retires one product
        is_active=pl.when(pl.col("product_id") == "nails").then(False).otherwise(pl.col("is_active"))
    )
    assert combo_pairs(build_combo_report("a", source, AS_OF, ComboConfig()).combos) == []


def test_tickets_outside_the_window_do_not_count() -> None:
    with pytest.raises(ValueError):
        build_combo_report("a", store(), DAY - timedelta(days=1), ComboConfig())


def test_rows_of_another_tenant_stop_the_report() -> None:
    class LeakySource(FrameBasketSource):
        def basket_lines(self, tenant_id: str) -> pl.DataFrame:
            return self._lines

    leaky = LeakySource([product("a", "x", 1)], tickets("a", [["x"]], {"x": 1}) + tickets("b", [["x"]], {"x": 1}))
    with pytest.raises(TenantMismatchError):
        build_combo_report("a", leaky, AS_OF, ComboConfig())


# The register source


def register_database(path: Path) -> Path:
    """A register database with the tables the ticket lines are read from."""
    with sqlite3.connect(path) as connection:
        connection.executescript(
            """
            CREATE TABLE sale (id TEXT PRIMARY KEY, tenant_id TEXT, status TEXT, total_cents INTEGER,
                               occurred_at TEXT, resolved_at TEXT, business_at TEXT);
            CREATE TABLE sale_line (id TEXT PRIMARY KEY, tenant_id TEXT, sale_id TEXT, product_id TEXT, unit TEXT,
                                    quantity_milli INTEGER, subtotal_cents INTEGER);
            CREATE TABLE sale_return (id TEXT PRIMARY KEY, tenant_id TEXT, sale_id TEXT, total_cents INTEGER);
            CREATE TABLE sale_return_line (id TEXT PRIMARY KEY, tenant_id TEXT, return_id TEXT, sale_line_id TEXT,
                                           quantity_milli INTEGER);
            INSERT INTO sale VALUES
                ('s1', 'a', 'completed', 3000, '2026-06-20T18:00:00Z', '2026-06-20T18:00:00Z', NULL),
                ('s2', 'a', 'completed', 1000, '2026-06-21T18:00:00Z', '2026-06-21T18:00:00Z', NULL),
                ('s3', 'a', 'cancelled', 1000, '2026-06-21T18:00:00Z', '2026-06-21T18:00:00Z', NULL),
                ('s4', 'b', 'completed', 1000, '2026-06-21T18:00:00Z', '2026-06-21T18:00:00Z', NULL);
            INSERT INTO sale_line VALUES
                ('l1', 'a', 's1', 'hammer', 'piece', 2000, 2000),
                ('l2', 'a', 's1', 'nails', 'piece', 1000, 500),
                ('l3', 'a', 's1', 'glue', 'piece', 1000, 500),
                ('l4', 'a', 's2', 'hammer', 'piece', 1000, 1000),
                ('l5', 'a', 's3', 'nails', 'piece', 1000, 1000),
                ('l6', 'b', 's4', 'hammer', 'piece', 1000, 1000);
            INSERT INTO sale_return VALUES ('r1', 'a', 's1', 1100), ('r2', 'a', 's2', 1000);
            INSERT INTO sale_return_line VALUES ('rl1', 'a', 'r1', 'l1', 1000), ('rl2', 'a', 'r1', 'l3', 1000),
                                                ('rl3', 'a', 'r2', 'l4', 1000);
            """
        )
    return path


def test_the_register_gives_net_ticket_lines_of_one_tenant(tmp_path: Path) -> None:
    lines = RegisterSqliteSource(register_database(tmp_path / "pos.db")).basket_lines("a")

    # A partial return subtracts its share, a product given back whole leaves the ticket, a sale given back whole
    # and an abandoned sale never count.
    assert lines.select("sale_id", "product_id", "quantity_milli", "revenue_cents").sort("product_id").rows() == [
        ("s1", "hammer", 1000, 1000),
        ("s1", "nails", 1000, 500),
    ]
    assert set(lines["tenant_id"]) == {"a"}


def test_the_dbt_marts_refuse_ticket_lines(tmp_path: Path) -> None:
    with pytest.raises(SourceError):
        DbtMartSource(tmp_path / "warehouse.duckdb").basket_lines("a")


# The endpoint and the command line


class FakeVerifier:
    def __init__(self, check: CallerCheck) -> None:
        self.result = check

    def check(self, access_token: str) -> CallerCheck:
        return self.result


@pytest.fixture
def client() -> Iterator[TestClient]:
    app.dependency_overrides[get_basket_source] = store
    yield TestClient(app)
    app.dependency_overrides.clear()


def ask(client: TestClient, path: str, check: CallerCheck) -> tuple[int, dict[str, object]]:
    app.dependency_overrides[get_identity_verifier] = lambda: FakeVerifier(check)
    response = client.get(path, headers={"Authorization": "Bearer token"})
    return response.status_code, response.json()


def test_the_endpoint_proposes_the_callers_own_combos(client: TestClient) -> None:
    status, body = ask(client, "/combos?as_of=2026-07-01&min_margin_bp=2000", CallerCheck("owner", "a"))

    assert status == 200
    assert [(row["product_a"], row["product_b"]) for row in body["combos"]] == [("hammer", "nails")]  # type: ignore[union-attr, index]
    assert body["summary"]["tenant_id"] == "a"  # type: ignore[index]


def test_the_endpoint_needs_an_owner(client: TestClient) -> None:
    assert ask(client, "/combos", CallerCheck("not_owner", "a"))[0] == 403
    assert client.get("/combos").status_code == 401


def test_the_endpoint_refuses_a_minimum_margin_out_of_range(client: TestClient) -> None:
    assert ask(client, "/combos?min_margin_bp=9500", CallerCheck("owner", "a"))[0] == 422


def test_the_endpoint_answers_404_without_tickets(client: TestClient) -> None:
    assert ask(client, "/combos?as_of=2026-07-01", CallerCheck("owner", "nobody")) == (404, {"detail": "no_history"})


def test_the_endpoint_fails_closed_without_a_source(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv(SOURCE_VARIABLE, raising=False)
    monkeypatch.delenv("ANALYTICS_REGISTER_DB", raising=False)
    try:
        status = ask(TestClient(app), "/combos", CallerCheck("owner", "a"))
        assert status == (503, {"detail": "combos_not_configured"})
    finally:
        app.dependency_overrides.clear()


def test_the_command_line_prints_the_combos(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    path = register_database(tmp_path / "pos.db")
    with sqlite3.connect(path) as connection:
        connection.executemany(
            "INSERT INTO sale VALUES (?, 'a', 'completed', 100, '2026-06-22T18:00:00Z', '2026-06-22T18:00:00Z', NULL)",
            [(f"x{number}",) for number in range(5)],
        )
        connection.executemany(
            "INSERT INTO sale_line VALUES (?, 'a', ?, ?, 'piece', 1000, 100)",
            [(f"x{number}-{item}", f"x{number}", item) for number in range(5) for item in ("saw", "blade")],
        )
        connection.executemany(
            "INSERT INTO sale VALUES (?, 'a', 'completed', 100, '2026-06-22T18:00:00Z', '2026-06-22T18:00:00Z', NULL)",
            [(f"y{number}",) for number in range(10)],
        )
        connection.executemany(
            "INSERT INTO sale_line VALUES (?, 'a', ?, 'glue', 'piece', 1000, 100)",
            [(f"y{number}-1", f"y{number}") for number in range(10)],
        )
        connection.executescript(
            """
            CREATE TABLE product (local_rowid INTEGER PRIMARY KEY, id TEXT UNIQUE, tenant_id TEXT, base_unit TEXT,
                                  is_sample INTEGER DEFAULT 0, is_active INTEGER DEFAULT 1, unit_cost_e6 INTEGER);
            CREATE TABLE stock_movement (id TEXT PRIMARY KEY, tenant_id TEXT, product_id TEXT, quantity_milli INTEGER,
                                         unit_cost_e6 INTEGER, occurred_at TEXT);
            CREATE TABLE audit_log (id TEXT PRIMARY KEY, tenant_id TEXT, user_id TEXT, action TEXT, entity TEXT,
                                    entity_id TEXT, detail TEXT, occurred_at TEXT);
            INSERT INTO product (id, tenant_id, base_unit, unit_cost_e6) VALUES
                ('saw', 'a', 'piece', 300000), ('blade', 'a', 'piece', 300000), ('glue', 'a', 'piece', 300000);
            """
        )

    code = cli_main(["combos", "--tenant", "a", "--source", str(path), "--as-of", "2026-07-01", "--min-margin", "20"])

    body = json.loads(capsys.readouterr().out)
    assert code == 0
    assert [(row["product_a"], row["product_b"]) for row in body["combos"]] == [("blade", "saw")]
    assert body["combos"][0]["margin_bp"] == 7000


def test_the_command_line_rejects_a_missing_database(tmp_path: Path) -> None:
    assert cli_main(["combos", "--tenant", "a", "--source", str(tmp_path / "missing.db")]) == 2
