"""F5-01: the core's PostgreSQL gives the same frames as the register database (ADR 0119).

One synthetic store is written twice: into a register-shaped SQLite file and into a PostgreSQL with every core
migration applied. Both adapters must return identical frames. The read-only role and row-level security are
checked against the same container.
"""

import json
import os
import re
import sqlite3
from collections.abc import Iterator
from dataclasses import dataclass, field
from datetime import date
from pathlib import Path

import polars as pl
import psycopg
import pytest
from fastapi import HTTPException
from polars.testing import assert_frame_equal

from pos_analytics.assortment.api import REGISTER_DB_VARIABLE, SOURCE_VARIABLE, get_inventory_source
from pos_analytics.assortment.cli import main as assortment_cli
from pos_analytics.forecast.mart_source import DbtMartSource
from pos_analytics.forecast.postgres_source import PASSWORD_VARIABLE, PostgresSalesSource
from pos_analytics.forecast.source_factory import open_source
from pos_analytics.forecast.sources import PromotionDataUnavailable, RegisterSqliteSource, SourceError
from pos_analytics.outcomes.promotions import measure_promotions

POSTGRES_IMAGE = "postgres:16.15@sha256:5db6dac2ef5dcff512f4f00a009c3c332b9f2f28f24277175bf3e4a3d02ef83a"
MIGRATIONS = Path(__file__).resolve().parents[2] / "core" / "src" / "main" / "resources" / "db" / "migration"
ANALYTICS_PASSWORD = "only-for-this-test"  # noqa: S105 - a throwaway container, never a real secret

TENANT_A = "019a4c00-0000-7000-8000-00000000000a"
TENANT_B = "019a4c00-0000-7000-8000-00000000000b"
REGISTER = "019a4c00-0000-7000-8000-0000000000ee"
USER = "019a4c00-0000-7000-8000-0000000000ff"


def uid(kind: int, number: int) -> str:
    """A UUIDv7-shaped id, which the core's tables require."""
    return f"019a4c{kind:02x}-0000-7000-8000-{number:012x}"


# The synthetic store ---------------------------------------------------------------------------------------------


@dataclass(frozen=True)
class Product:
    tenant: str
    id: str
    name: str
    unit: str
    created_at: str
    active: bool = True
    # The cost the owner typed in the register, which the core keeps since V34 (ADR 0121).
    unit_cost_e6: int | None = None


@dataclass(frozen=True)
class Receipt:
    tenant: str
    id: str
    product: str
    source: str
    quantity_milli: int
    unit_cost_e6: int | None
    occurred_at: str


@dataclass(frozen=True)
class Adjustment:
    tenant: str
    id: str
    product: str
    type: str
    quantity_milli: int
    occurred_at: str


@dataclass(frozen=True)
class Line:
    id: str
    product: str
    unit: str
    quantity_milli: int
    subtotal_cents: int


@dataclass(frozen=True)
class Sale:
    tenant: str
    id: str
    completed_at: str
    lines: tuple[Line, ...]
    business_date: str | None = None

    @property
    def subtotal_cents(self) -> int:
        return sum(line.subtotal_cents for line in self.lines)

    @property
    def tax_cents(self) -> int:
        return (self.subtotal_cents * 16 + 50) // 100

    @property
    def total_cents(self) -> int:
        return self.subtotal_cents + self.tax_cents


@dataclass(frozen=True)
class Return:
    tenant: str
    id: str
    sale: str
    occurred_at: str
    total_cents: int
    lines: tuple[tuple[str, str, int], ...]  # (id, sale line id, quantity_milli)


@dataclass(frozen=True)
class DayMove:
    tenant: str
    id: str
    sale: str
    from_date: str
    to_date: str
    occurred_at: str


@dataclass(frozen=True)
class LinePromotion:
    """A rule that took something off a sale line, as F3-14 records it in both databases."""

    tenant: str
    sale: str
    line: str
    position: int
    rule: str
    discount_cents: int


@dataclass
class Store:
    products: list[Product] = field(default_factory=list)
    receipts: list[Receipt] = field(default_factory=list)
    adjustments: list[Adjustment] = field(default_factory=list)
    sales: list[Sale] = field(default_factory=list)
    returns: list[Return] = field(default_factory=list)
    moves: list[DayMove] = field(default_factory=list)
    promotions: list[LinePromotion] = field(default_factory=list)


DRILL, CABLE, NAILS, RETIRED, SAW = (uid(0x20, n) for n in range(1, 6))
DRILL_DEAL, CABLE_DEAL, ORDER_DEAL = (uid(0x80, n) for n in range(1, 4))


def synthetic_store() -> Store:
    """Two businesses with every rule the adapters must agree on: returns, moves, late captures and midnight."""
    store = Store()
    store.products = [
        Product(TENANT_A, DRILL, "Taladro", "piece", "2026-02-20T17:00:00Z"),
        Product(TENANT_A, CABLE, "Cable", "meter", "2026-02-21T05:30:00Z", unit_cost_e6=2_800_000),  # local day 02-20
        Product(TENANT_A, NAILS, "Clavo", "kilogram", "2026-02-22T17:00:00Z"),
        Product(TENANT_A, RETIRED, "Brocha vieja", "piece", "2026-02-22T17:00:00Z", active=False),
        Product(TENANT_B, SAW, "Sierra", "piece", "2026-02-20T17:00:00Z"),
    ]
    store.receipts = [
        Receipt(TENANT_A, uid(0x30, 1), CABLE, "opening_balance", 100_000, 3_000_000, "2026-03-01T18:00:00Z"),
        Receipt(TENANT_A, uid(0x30, 2), DRILL, "purchase", 10_000, 40_000_000, "2026-03-01T18:00:00Z"),
        Receipt(TENANT_A, uid(0x30, 3), DRILL, "purchase", 5_000, 42_000_000, "2026-03-05T18:00:00Z"),
        Receipt(TENANT_B, uid(0x30, 4), SAW, "purchase", 9_000, 1_000_000, "2026-03-01T18:00:00Z"),
        # First stock typed without a cost: stock without a cost, never at zero.
        Receipt(TENANT_A, uid(0x30, 5), NAILS, "opening_balance", 1_000, None, "2026-03-01T18:00:00Z"),
    ]
    store.adjustments = [
        Adjustment(TENANT_A, uid(0x31, 1), NAILS, "adjustment", 2_000, "2026-03-02T18:00:00Z"),
        Adjustment(TENANT_A, uid(0x31, 2), CABLE, "waste", -500, "2026-03-06T18:00:00Z"),
    ]
    store.sales = [
        # Charged after midnight UTC: still the 2nd in the store. A partial return follows.
        Sale(TENANT_A, uid(0x40, 1), "2026-03-03T02:00:00Z",
             (Line(uid(0x41, 1), DRILL, "piece", 2_000, 20_000), Line(uid(0x41, 2), CABLE, "meter", 1_500, 4_500))),
        # Given back whole: a cancelled sale, never demand.
        Sale(TENANT_A, uid(0x40, 2), "2026-03-04T18:00:00Z", (Line(uid(0x41, 3), CABLE, "meter", 3_000, 9_000),)),
        # Captured the next morning for the 9th (E1-60).
        Sale(TENANT_A, uid(0x40, 3), "2026-03-10T15:00:00Z", (Line(uid(0x41, 4), DRILL, "piece", 1_000, 10_345),),
             business_date="2026-03-09"),
        # Moved twice (E1-74): the latest move wins.
        Sale(TENANT_A, uid(0x40, 4), "2026-03-11T20:00:00Z", (Line(uid(0x41, 5), NAILS, "kilogram", 250, 1_000),)),
        # 23:30 in the store.
        Sale(TENANT_A, uid(0x40, 5), "2026-03-14T05:30:00Z", (Line(uid(0x41, 6), CABLE, "meter", 2_000, 6_000),)),
        # The returned share of 1,001 cents for one of three pieces rounds half up to 334.
        Sale(TENANT_A, uid(0x40, 6), "2026-03-15T18:00:00Z", (Line(uid(0x41, 7), DRILL, "piece", 3_000, 1_001),)),
        Sale(TENANT_B, uid(0x40, 7), "2026-03-04T18:00:00Z", (Line(uid(0x41, 8), SAW, "piece", 1_000, 5_000),)),
    ]
    by_id = {sale.id: sale for sale in store.sales}
    store.returns = [
        Return(TENANT_A, uid(0x50, 1), uid(0x40, 1), "2026-03-04T17:00:00Z", 11_600, ((uid(0x51, 1), uid(0x41, 1), 1_000),)),
        Return(TENANT_A, uid(0x50, 2), uid(0x40, 2), "2026-03-04T19:00:00Z", by_id[uid(0x40, 2)].total_cents,
               ((uid(0x51, 2), uid(0x41, 3), 3_000),)),
        Return(TENANT_A, uid(0x50, 3), uid(0x40, 6), "2026-03-16T18:00:00Z", 387, ((uid(0x51, 3), uid(0x41, 7), 1_000),)),
    ]
    store.moves = [
        DayMove(TENANT_A, uid(0x60, 1), uid(0x40, 4), "2026-03-11", "2026-03-12", "2026-03-12T16:00:00Z"),
        DayMove(TENANT_A, uid(0x60, 2), uid(0x40, 4), "2026-03-12", "2026-03-13", "2026-03-13T16:00:00Z"),
    ]
    store.promotions = [
        # A partly returned line keeps its rule.
        LinePromotion(TENANT_A, uid(0x40, 1), uid(0x41, 1), 1, DRILL_DEAL, 500),
        # Two rules on one line: it counts for the first.
        LinePromotion(TENANT_A, uid(0x40, 3), uid(0x41, 4), 1, DRILL_DEAL, 300),
        LinePromotion(TENANT_A, uid(0x40, 3), uid(0x41, 4), 2, ORDER_DEAL, 100),
        LinePromotion(TENANT_A, uid(0x40, 5), uid(0x41, 6), 1, CABLE_DEAL, 200),
        # The sale given back whole never counts, promoted or not.
        LinePromotion(TENANT_A, uid(0x40, 2), uid(0x41, 3), 1, CABLE_DEAL, 100),
    ]
    return store


def register_moment(day: str) -> str:
    """The moment the register writes for a business day: noon in the store."""
    return f"{day}T18:00:00.000Z"


def write_register_database(path: Path, store: Store) -> Path:
    """Write the store as the register keeps it: a ledger with sales and returns, and the moves as their latest day."""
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
            CREATE TABLE sale_day_current (sale_id TEXT PRIMARY KEY, to_day TEXT, business_at TEXT);
            CREATE TABLE sale_line_promotion (tenant_id TEXT, sale_line_id TEXT, position INTEGER, sale_id TEXT,
                                              rule_id TEXT, rule_revision INTEGER, rule_name TEXT, discount_cents INTEGER,
                                              PRIMARY KEY (sale_line_id, position));
            """
        )
        for product in store.products:
            connection.execute(
                "INSERT INTO product (id, tenant_id, name, base_unit, is_active, unit_cost_e6) VALUES (?, ?, ?, ?, ?, ?)",
                (product.id, product.tenant, product.name, product.unit, int(product.active), product.unit_cost_e6),
            )
            connection.execute(
                "INSERT INTO audit_log VALUES (?, ?, ?, 'product.create', 'product', ?, '', ?)",
                (f"audit-{product.id}", product.tenant, USER, product.id, product.created_at),
            )
        ledger: list[tuple[object, ...]] = []
        for receipt in store.receipts:
            ledger.append((receipt.id, receipt.tenant, receipt.product, receipt.source, receipt.quantity_milli,
                           receipt.unit_cost_e6, receipt.occurred_at))
        for adjustment in store.adjustments:
            ledger.append((adjustment.id, adjustment.tenant, adjustment.product, adjustment.type, adjustment.quantity_milli,
                           None, adjustment.occurred_at))
        lines = {line.id: (sale, line) for sale in store.sales for line in sale.lines}
        for sale in store.sales:
            business_at = register_moment(sale.business_date) if sale.business_date else None
            connection.execute(
                "INSERT INTO sale VALUES (?, ?, 'completed', ?, ?, ?, ?)",
                (sale.id, sale.tenant, sale.total_cents, sale.completed_at, sale.completed_at, business_at),
            )
            for line in sale.lines:
                connection.execute(
                    "INSERT INTO sale_line VALUES (?, ?, ?, ?, ?, ?, ?)",
                    (line.id, sale.tenant, sale.id, line.product, line.unit, line.quantity_milli, line.subtotal_cents),
                )
                ledger.append((f"mv-{line.id}", sale.tenant, line.product, "sale", -line.quantity_milli, None, sale.completed_at))
        for sale_return in store.returns:
            connection.execute(
                "INSERT INTO sale_return VALUES (?, ?, ?, ?)",
                (sale_return.id, sale_return.tenant, sale_return.sale, sale_return.total_cents),
            )
            for line_id, sale_line_id, quantity in sale_return.lines:
                connection.execute(
                    "INSERT INTO sale_return_line VALUES (?, ?, ?, ?, ?)",
                    (line_id, sale_return.tenant, sale_return.id, sale_line_id, quantity),
                )
                product = lines[sale_line_id][1].product
                ledger.append((f"mv-{line_id}", sale_return.tenant, product, "return", quantity, None, sale_return.occurred_at))
        # The register appends to its ledger in time order, which is what its "last cost" relies on.
        for row in sorted(ledger, key=lambda movement: str(movement[6])):
            connection.execute(
                "INSERT INTO stock_movement VALUES (?, ?, ?, ?, ?, ?, 'test', ?, ?)", (*row[:6], row[0], row[6])
            )
        latest: dict[str, DayMove] = {}
        for move in sorted(store.moves, key=lambda move: move.occurred_at):
            latest[move.sale] = move
        for move in latest.values():
            connection.execute(
                "INSERT INTO sale_day_current VALUES (?, ?, ?)", (move.sale, move.to_date, register_moment(move.to_date))
            )
        for promotion in store.promotions:
            connection.execute(
                "INSERT INTO sale_line_promotion VALUES (?, ?, ?, ?, ?, 1, 'promo', ?)",
                (promotion.tenant, promotion.line, promotion.position, promotion.sale, promotion.rule,
                 promotion.discount_cents),
            )
        # A sale abandoned before being charged stays in the register and never reaches the core.
        connection.execute(
            "INSERT INTO sale VALUES ('abandoned', ?, 'cancelled', 500, '2026-03-05T18:00:00Z', '2026-03-05T18:00:00Z', NULL)",
            (TENANT_A,),
        )
        connection.execute("INSERT INTO sale_line VALUES ('abandoned-1', ?, 'abandoned', ?, 'piece', 1000, 431)", (TENANT_A, DRILL))
    return path


def write_core_database(connection: psycopg.Connection, store: Store) -> None:
    """Write the store as the core keeps it after the registers synced it."""
    with connection.transaction():
        for sequence, product in enumerate(store.products, start=1):
            connection.execute(
                """INSERT INTO product (tenant_id, id, name, status, unit, idempotency_key, created_at, unit_cost_e6)
                   VALUES (%s, %s, %s, %s, %s, %s, %s, %s)""",
                (product.tenant, product.id, product.name, "active" if product.active else "inactive", product.unit,
                 uid(0x21, sequence), product.created_at, product.unit_cost_e6),
            )
        for receipt in store.receipts:
            connection.execute(
                """INSERT INTO stock_receipt (tenant_id, id, op_id, product_id, source, quantity_milli, unit_cost_e6, occurred_at)
                   VALUES (%s, %s, %s, %s, %s, %s, %s, %s)""",
                (receipt.tenant, receipt.id, receipt.id, receipt.product, receipt.source, receipt.quantity_milli,
                 receipt.unit_cost_e6, receipt.occurred_at),
            )
        for adjustment in store.adjustments:
            connection.execute(
                """INSERT INTO stock_movement (tenant_id, id, op_id, product_id, type, quantity_milli, reason, user_id, occurred_at)
                   VALUES (%s, %s, %s, %s, %s, %s, 'conteo', %s, %s)""",
                (adjustment.tenant, adjustment.id, adjustment.id, adjustment.product, adjustment.type,
                 adjustment.quantity_milli, USER, adjustment.occurred_at),
            )
        for folio, sale in enumerate(store.sales, start=1):
            connection.execute(
                """INSERT INTO sale (tenant_id, id, op_id, register_id, folio, completed_at, subtotal_cents, tax_cents,
                                     total_cents, business_date)
                   VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s)""",
                (sale.tenant, sale.id, sale.id, REGISTER, folio, sale.completed_at, sale.subtotal_cents, sale.tax_cents,
                 sale.total_cents, sale.business_date),
            )
            for number, line in enumerate(sale.lines, start=1):
                tax = (line.subtotal_cents * 16 + 50) // 100
                connection.execute(
                    """INSERT INTO sale_line (tenant_id, id, sale_id, line_number, product_id, product_name, unit,
                                              quantity_milli, unit_price_e4, tax_factor, tax_rate_bp, subtotal_cents,
                                              tax_cents, line_total_cents)
                       VALUES (%s, %s, %s, %s, %s, 'producto', %s, %s, 0, 'rate', 1600, %s, %s, %s)""",
                    (sale.tenant, line.id, sale.id, number, line.product, line.unit, line.quantity_milli,
                     line.subtotal_cents, tax, line.subtotal_cents + tax),
                )
        for sale_return in store.returns:
            connection.execute(
                """INSERT INTO sync_operation (tenant_id, op_id, register_id, type, occurred_at, status, raw_operation)
                   VALUES (%s, %s, %s, 'return.registered', %s, 'accepted', '{}'::jsonb)""",
                (sale_return.tenant, sale_return.id, REGISTER, sale_return.occurred_at),
            )
            connection.execute(
                """INSERT INTO sale_return (tenant_id, id, op_id, sale_id, cash_session_id, requested_by, authorized_by,
                                            reason, total_cents)
                   VALUES (%s, %s, %s, %s, %s, %s, %s, 'cliente', %s)""",
                (sale_return.tenant, sale_return.id, sale_return.id, sale_return.sale, REGISTER, USER, USER,
                 sale_return.total_cents),
            )
            for line_id, sale_line_id, quantity in sale_return.lines:
                connection.execute(
                    """INSERT INTO sale_return_line (tenant_id, id, return_id, sale_line_id, quantity_milli, refund_cents)
                       VALUES (%s, %s, %s, %s, %s, 1)""",
                    (sale_return.tenant, line_id, sale_return.id, sale_line_id, quantity),
                )
        for move in store.moves:
            connection.execute(
                """INSERT INTO sale_day_move (tenant_id, id, op_id, sale_id, from_date, to_date, moved_by, authorized_by,
                                              reason, occurred_at)
                   VALUES (%s, %s, %s, %s, %s, %s, %s, %s, 'otro día', %s)""",
                (move.tenant, move.id, move.id, move.sale, move.from_date, move.to_date, USER, USER, move.occurred_at),
            )
        for promotion in store.promotions:
            connection.execute(
                """INSERT INTO sale_line_promotion (tenant_id, sale_line_id, position, sale_id, rule_id, rule_revision,
                                                 rule_name, discount_cents)
                   VALUES (%s, %s, %s, %s, %s, 1, 'promo', %s)""",
                (promotion.tenant, promotion.line, promotion.position, promotion.sale, promotion.rule,
                 promotion.discount_cents),
            )


# The PostgreSQL container ----------------------------------------------------------------------------------------


def _docker_is_available() -> bool:
    """Whether a Docker daemon answers, so the container tests can run."""
    try:
        import docker

        docker.from_env().ping()
    except Exception:  # noqa: BLE001 - any failure means there is no daemon to use
        return False
    return True


def apply_core_migrations(connection: psycopg.Connection) -> int:
    """Apply every Flyway migration of the core in version order, each in its own transaction, as Flyway does."""
    files = sorted(MIGRATIONS.glob("V*__*.sql"), key=lambda path: int(re.match(r"V(\d+)__", path.name).group(1)))  # type: ignore[union-attr]
    for path in files:
        with connection.transaction():
            connection.execute(path.read_text(encoding="utf-8"))  # type: ignore[arg-type]
    return len(files)


@dataclass(frozen=True)
class CoreDatabase:
    admin_url: str
    analytics_url: str


@pytest.fixture(scope="module")
def core_database() -> Iterator[CoreDatabase]:
    """A PostgreSQL 16 like production, with the core's migrations and the synthetic store in it."""
    if not _docker_is_available():
        if os.environ.get("REQUIRE_DOCKER") == "1":
            pytest.fail("REQUIRE_DOCKER=1 but no Docker daemon answers")
        pytest.skip("no Docker daemon to run PostgreSQL")
    from testcontainers.community.postgres import PostgresContainer

    with PostgresContainer(POSTGRES_IMAGE, username="migrator", password="migrator", dbname="pos", driver=None) as container:  # noqa: S106
        host, port = container.get_container_host_ip(), container.get_exposed_port(5432)
        admin_url = f"postgresql://migrator:migrator@{host}:{port}/pos"
        with psycopg.connect(admin_url) as connection:
            apply_core_migrations(connection)
            # What the owner does once in production (docs/despliegue-en-la-nube.md, step 8).
            connection.execute(f"ALTER ROLE pos_analytics PASSWORD '{ANALYTICS_PASSWORD}'")
            connection.commit()
            write_core_database(connection, synthetic_store())
        yield CoreDatabase(admin_url, f"postgresql://pos_analytics@{host}:{port}/pos")


@pytest.fixture(scope="module")
def register_db(tmp_path_factory: pytest.TempPathFactory) -> Path:
    """The same store as the register keeps it."""
    return write_register_database(tmp_path_factory.mktemp("register") / "pos.db", synthetic_store())


@pytest.fixture
def core_source(core_database: CoreDatabase) -> PostgresSalesSource:
    """The adapter, connected with the read-only role and its password from the environment."""
    return PostgresSalesSource.from_url(core_database.analytics_url, {PASSWORD_VARIABLE: ANALYTICS_PASSWORD})


def sorted_frame(frame: pl.DataFrame) -> pl.DataFrame:
    """Order a frame by every column, so two adapters can be compared row by row."""
    return frame.sort(frame.columns)


# Parity ----------------------------------------------------------------------------------------------------------


@pytest.mark.parametrize(
    "method", ["daily_demand", "sold_lines", "basket_lines", "promotion_lines", "stock_movements", "products"]
)
@pytest.mark.parametrize("tenant", [TENANT_A, TENANT_B])
def test_the_core_gives_the_same_frames_as_the_register(
    core_source: PostgresSalesSource, register_db: Path, method: str, tenant: str
) -> None:
    register_frame = getattr(RegisterSqliteSource(register_db), method)(tenant)
    core_frame = getattr(core_source, method)(tenant)

    assert register_frame.height > 0
    assert_frame_equal(sorted_frame(core_frame), sorted_frame(register_frame))


def test_the_rules_hold_in_the_core_frames(core_source: PostgresSalesSource) -> None:
    sold = {(row["product_id"], row["day"]): row for row in core_source.sold_lines(TENANT_A).iter_rows(named=True)}
    products = {row["product_id"]: row for row in core_source.products(TENANT_A).iter_rows(named=True)}
    stock = core_source.stock_movements(TENANT_A).group_by("product_id").agg(pl.col("quantity_milli").sum())

    assert sold[(DRILL, date(2026, 3, 2))]["quantity_milli"] == 1_000  # two sold after midnight UTC, one returned
    assert sold[(DRILL, date(2026, 3, 2))]["revenue_cents"] == 10_000
    assert (CABLE, date(2026, 3, 4)) not in sold  # given back whole
    assert (DRILL, date(2026, 3, 9)) in sold  # captured late for the 9th
    assert (NAILS, date(2026, 3, 13)) in sold and (NAILS, date(2026, 3, 12)) not in sold  # the latest move wins
    assert (CABLE, date(2026, 3, 13)) in sold  # 23:30 in the store
    assert sold[(DRILL, date(2026, 3, 15))]["revenue_cents"] == 667  # 1,001 - 334
    assert products[DRILL]["unit_cost_e6"] == 42_000_000  # no typed cost: the last entry
    assert products[CABLE]["unit_cost_e6"] == 2_800_000  # the cost the owner typed wins over the opening entry
    assert products[NAILS]["unit_cost_e6"] is None  # never zero
    assert products[RETIRED]["is_active"] is False
    assert products[CABLE]["created_day"] == date(2026, 2, 20)
    assert dict(stock.iter_rows()) [DRILL] == 15_000 - 2_000 + 1_000 - 1_000 - 3_000 + 1_000


# Promotions (F5-09 over F3-14, ADR 0146) ---------------------------------------------------------------------


def test_the_core_gives_each_line_its_first_promotion_rule(core_source: PostgresSalesSource) -> None:
    lines = core_source.promotion_lines(TENANT_A)
    rules = {(row["sale_id"], row["product_id"]): row["promotion_rule_id"] for row in lines.iter_rows(named=True)}

    assert rules[(uid(0x40, 1), DRILL)] == DRILL_DEAL
    assert rules[(uid(0x40, 3), DRILL)] == DRILL_DEAL  # the first of its two rules
    assert rules[(uid(0x40, 5), CABLE)] == CABLE_DEAL
    assert rules[(uid(0x40, 4), NAILS)] is None  # no promotion touched it
    assert ORDER_DEAL not in set(lines["promotion_rule_id"].drop_nulls())
    assert (uid(0x40, 2), CABLE) not in rules  # given back whole
    assert core_source.promotion_lines(TENANT_B)["promotion_rule_id"].null_count() == 1


def test_the_promotion_outcomes_read_the_core_end_to_end(core_source: PostgresSalesSource) -> None:
    report = measure_promotions(TENANT_A, core_source, date(2026, 4, 1))

    assert report.summary["status"] == "ok"
    assert {rule["rule_id"] for rule in report.rules} == {DRILL_DEAL, CABLE_DEAL}
    assert all(isinstance(rule["promo_revenue_cents"], int) for rule in report.rules)


def test_a_core_that_has_not_granted_the_promotions_says_there_is_no_data(
    core_database: CoreDatabase, core_source: PostgresSalesSource
) -> None:
    with psycopg.connect(core_database.admin_url, autocommit=True) as admin:
        admin.execute("REVOKE SELECT ON sale_line_promotion FROM pos_analytics")
        try:
            with pytest.raises(PromotionDataUnavailable):
                core_source.promotion_lines(TENANT_A)
            report = measure_promotions(TENANT_A, core_source, date(2026, 4, 1))
        finally:
            admin.execute("GRANT SELECT ON sale_line_promotion TO pos_analytics")

    assert report.summary["status"] == "no_promotion_data"


# Isolation and the read-only role --------------------------------------------------------------------------------


def analytics_connection(database: CoreDatabase) -> psycopg.Connection:
    """Connect as `pos_analytics`, the role the service uses."""
    return psycopg.connect(database.analytics_url, password=ANALYTICS_PASSWORD)


def test_without_a_pinned_tenant_the_role_sees_nothing(core_database: CoreDatabase) -> None:
    with analytics_connection(core_database) as connection:
        assert connection.execute("SELECT count(*) FROM sale").fetchone() == (0,)


def test_a_pinned_tenant_sees_only_its_own_rows_even_without_a_filter(core_database: CoreDatabase) -> None:
    with analytics_connection(core_database) as connection:
        connection.execute("SELECT set_config('app.tenant_id', %s, true)", [TENANT_B])
        tenants = connection.execute("SELECT DISTINCT tenant_id::text FROM sale_line").fetchall()

    assert tenants == [(TENANT_B,)]


@pytest.mark.parametrize(
    "statement",
    [
        "INSERT INTO stock_movement (id, op_id, product_id, type, quantity_milli, reason, user_id, occurred_at) "
        f"VALUES ('{uid(0x70, 1)}', '{uid(0x70, 1)}', '{DRILL}', 'adjustment', 1, 'x', '{USER}', now())",
        "SELECT raw_operation FROM sync_operation",
        "SELECT * FROM app_user",
        # The owner's review of the promotions stays out of analytics (ADR 0146).
        "SELECT * FROM promotion_discrepancy",
        "SELECT * FROM promotion_discrepancy_review",
        "SELECT * FROM promotion_rule_revision",
    ],
)
def test_the_role_cannot_write_nor_read_beyond_its_grants(core_database: CoreDatabase, statement: str) -> None:
    with analytics_connection(core_database) as connection:
        connection.execute("SELECT set_config('app.tenant_id', %s, true)", [TENANT_A])
        with pytest.raises(psycopg.Error):
            connection.execute(statement)


def test_each_tenant_gets_only_its_own_products(core_source: PostgresSalesSource) -> None:
    assert set(core_source.products(TENANT_B)["product_id"]) == {SAW}
    assert set(core_source.products(TENANT_A)["tenant_id"]) == {TENANT_A}


def test_a_tenant_that_is_not_a_uuid_is_refused(core_source: PostgresSalesSource) -> None:
    with pytest.raises(SourceError, match="not a UUID"):
        core_source.daily_demand("a")


def test_a_wrong_password_is_a_source_error_that_never_shows_it(core_database: CoreDatabase) -> None:
    source = PostgresSalesSource.from_url(core_database.analytics_url, {PASSWORD_VARIABLE: "wrong-password"})

    with pytest.raises(SourceError) as raised:
        source.daily_demand(TENANT_A)

    assert "wrong-password" not in str(raised.value)


# Choosing a source -----------------------------------------------------------------------------------------------


def test_a_password_in_the_url_is_refused() -> None:
    with pytest.raises(SourceError, match=PASSWORD_VARIABLE):
        open_source("postgres://pos_analytics:secret@db.example.com:5432/postgres", {})


def test_the_source_is_picked_by_its_shape(tmp_path: Path) -> None:
    assert isinstance(open_source("postgresql://pos_analytics@db.example.com/postgres", {}), PostgresSalesSource)
    assert isinstance(open_source(str(tmp_path / "warehouse.duckdb")), DbtMartSource)
    assert isinstance(open_source("duckdb://" + str(tmp_path / "w.db")), DbtMartSource)
    assert isinstance(open_source(str(tmp_path / "pos.db")), RegisterSqliteSource)
    with pytest.raises(SourceError):
        open_source("  ")


# The command line and the API ------------------------------------------------------------------------------------


def test_the_command_line_reads_the_core_with_the_password_from_the_environment(
    core_database: CoreDatabase, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setenv(PASSWORD_VARIABLE, ANALYTICS_PASSWORD)

    code = assortment_cli(["abc", "--tenant", TENANT_A, "--source", core_database.analytics_url, "--as-of", "2026-03-20"])

    assert code == 0
    body = json.loads(capsys.readouterr().out)
    assert {row["product_id"] for row in body["products"]} >= {DRILL, CABLE}


def test_the_command_line_refuses_a_password_in_the_url(capsys: pytest.CaptureFixture[str]) -> None:
    code = assortment_cli(["abc", "--tenant", TENANT_A, "--source", "postgres://pos_analytics:secret@localhost/pos"])

    assert code == 2
    assert PASSWORD_VARIABLE in capsys.readouterr().err


def test_the_api_reads_the_source_from_its_configuration(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    monkeypatch.setenv(SOURCE_VARIABLE, "postgres://pos_analytics@db.example.com/postgres")
    monkeypatch.setenv(REGISTER_DB_VARIABLE, str(tmp_path / "pos.db"))
    assert isinstance(get_inventory_source(), PostgresSalesSource)

    monkeypatch.setenv(SOURCE_VARIABLE, "postgres://pos_analytics:secret@db.example.com/postgres")
    with pytest.raises(HTTPException) as refused:
        get_inventory_source()
    assert refused.value.status_code == 503

    monkeypatch.delenv(SOURCE_VARIABLE)
    assert isinstance(get_inventory_source(), RegisterSqliteSource)
