"""Generator of the fixed evaluation set (F5-15, ADR 0139). Every business, product and ticket here is invented.

The committed files under `data/<version>/` are this generator's output; a test checks that running it again gives
the same bytes, so the set never drifts silently. A new set is a new version folder, never an edit of an old one.

- `eval-hardware-3y`: three years of a hardware store, with planted seasons (rainy season, December, back to school),
  steady and intermittent products, a busy Saturday, and tickets with planted combos (one of them below the margin).
- `eval-store-2y`: a bit over two years, with two seasons and a growing trend.
- `eval-young-30w`: thirty weeks with one big spike, where the only right answer about seasons is «not enough history».
"""

import argparse
import json
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import date, timedelta
from pathlib import Path
from typing import Any, Final

import numpy as np
import polars as pl

from pos_analytics.forecast.sources import BASKET_SCHEMA, DEMAND_SCHEMA, PRODUCT_SCHEMA
from pos_analytics.seasons.profile import annual_profile

EVAL_SET_VERSION: Final = "v1"
DATA_DIR: Final = Path(__file__).parent / "data"
SEED: Final = 20261224
PESO_E6: Final = 1_000_000
# Monday to Saturday carry the sales; Saturday is the busiest day and Sunday the store is closed.
WEEKDAY_WEIGHTS: Final = np.array([0.15, 0.14, 0.14, 0.15, 0.17, 0.25, 0.0])


@dataclass(frozen=True)
class SeasonShape:
    """A planted season: demand climbs for `lead` weeks, holds `length` weeks at `1 + lift`, then falls in 2 weeks."""

    peak_week: int
    lead: int
    length: int
    lift: float


@dataclass(frozen=True)
class PlantedProduct:
    """One invented product and how it sells."""

    product_id: str
    unit: str
    level: float
    cost_pesos: int
    kind: str  # "seasonal", "steady" or "intermittent"
    season: SeasonShape | None = None
    trend_per_year: float = 0.0


@dataclass(frozen=True)
class PlantedTenant:
    """One invented business."""

    tenant_id: str
    first_monday: date
    weeks: int
    products: tuple[PlantedProduct, ...]
    spike: tuple[str, int, float] | None = None


def _hardware_products() -> tuple[PlantedProduct, ...]:
    seasonal = (
        PlantedProduct("waterproofing-19l", "piece", 6, 900, "seasonal", SeasonShape(18, 4, 8, 2.0)),
        PlantedProduct("gutter-sealant", "piece", 8, 60, "seasonal", SeasonShape(20, 3, 6, 1.6)),
        PlantedProduct("christmas-lights", "piece", 3, 80, "seasonal", SeasonShape(47, 3, 4, 3.0)),
        PlantedProduct("extension-cord", "piece", 10, 70, "seasonal", SeasonShape(48, 2, 3, 1.2)),
        PlantedProduct("school-glue", "piece", 12, 8, "seasonal", SeasonShape(31, 2, 3, 1.5)),
        PlantedProduct("garden-hose", "meter", 40, 9, "seasonal", SeasonShape(12, 3, 6, 1.0)),
    )
    steady = tuple(
        PlantedProduct(f"steady-{name}", unit, level, cost, "steady", trend_per_year=trend)
        for name, unit, level, cost, trend in (
            ("cement-50kg", "piece", 30, 180, 0.05), ("sand-m3", "piece", 8, 300, 0.0), ("paint-white-4l", "piece", 9, 250, 0.1),
            ("brush-3in", "piece", 14, 25, 0.0), ("pvc-pipe-1in", "meter", 60, 12, -0.05), ("pvc-glue", "piece", 7, 40, 0.0),
            ("drill-500w", "piece", 3, 640, 0.0), ("drill-bits", "piece", 4, 40, 0.0), ("nails-kg", "kilogram", 12, 35, 0.0),
            ("wire-12awg", "meter", 80, 6, 0.08), ("screws-box", "piece", 10, 30, 0.0), ("sandpaper", "piece", 20, 4, 0.0),
        )
    )
    intermittent = tuple(
        PlantedProduct(f"rare-{name}", "piece", level, cost, "intermittent")
        for name, level, cost in (("ladder", 0.4, 900), ("wheelbarrow", 0.3, 700), ("pipe-wrench", 0.6, 220),
                                  ("water-pump", 0.2, 1500), ("toilet", 0.5, 1100), ("faucet", 0.8, 300))
    )
    return seasonal + steady + intermittent


def _store_products() -> tuple[PlantedProduct, ...]:
    seasonal = (
        PlantedProduct("roof-sealant", "piece", 5, 500, "seasonal", SeasonShape(21, 4, 7, 1.8), 0.15),
        PlantedProduct("heater-element", "piece", 4, 120, "seasonal", SeasonShape(50, 3, 5, 1.4), 0.15),
    )
    steady = tuple(
        PlantedProduct(f"steady-{index}", "piece", 6 + 3 * index, 20 + index, "steady", trend_per_year=0.15)
        for index in range(10)
    )
    intermittent = tuple(PlantedProduct(f"rare-{index}", "piece", 0.5, 300, "intermittent") for index in range(4))
    return seasonal + steady + intermittent


def _young_products() -> tuple[PlantedProduct, ...]:
    steady = tuple(PlantedProduct(f"steady-{index}", "piece", 5 + 2 * index, 30, "steady") for index in range(8))
    rare = tuple(PlantedProduct(f"rare-{index}", "piece", 0.6, 200, "intermittent") for index in range(3))
    return steady + rare + (PlantedProduct("fan-16in", "piece", 2, 350, "steady"),)


TENANTS: Final = (
    PlantedTenant("eval-hardware-3y", date(2023, 1, 2), 156, _hardware_products()),
    PlantedTenant("eval-store-2y", date(2024, 11, 4), 110, _store_products()),
    PlantedTenant("eval-young-30w", date(2026, 5, 25), 30, _young_products(), spike=("fan-16in", 12, 6.0)),
)
# Planted pairs of the tickets: (product a, product b, share of tickets). The drill and its bits sell together but at a
# margin below the 15 % minimum, so the filter must leave them out.
COMBO_PAIRS: Final = (("steady-cement-50kg", "steady-sand-m3", 0.10), ("steady-brush-3in", "steady-paint-white-4l", 0.08),
                      ("steady-pvc-glue", "steady-pvc-pipe-1in", 0.07), ("steady-drill-500w", "steady-drill-bits", 0.05))
BELOW_MARGIN_PAIR: Final = ("steady-drill-500w", "steady-drill-bits")
BASKET_TENANT: Final = "eval-hardware-3y"
BASKET_DAYS: Final = 180
BASKETS: Final = 1_200


def season_multiplier(shape: SeasonShape, position: np.ndarray) -> np.ndarray:
    """The expected demand over the usual week at each position of the year (0 to 51)."""
    start = shape.peak_week
    offset = np.mod(position - start, 52)
    before = np.mod(start - position, 52)
    bump = np.zeros(position.size)
    bump[offset < shape.length] = 1.0
    falling = (offset >= shape.length) & (offset < shape.length + 2)
    bump[falling] = 1.0 - (offset[falling] - shape.length + 1) / 3
    rising = (before > 0) & (before <= shape.lead) & (bump == 0)
    bump[rising] = 1.0 - before[rising] / (shape.lead + 1)
    return 1.0 + shape.lift * bump


def _expected(tenant: PlantedTenant, product: PlantedProduct) -> np.ndarray:
    """Expected weekly demand of a product over the tenant's history, in whole units."""
    weeks = np.arange(tenant.weeks)
    positions = np.array([(tenant.first_monday + timedelta(weeks=int(week))).isocalendar().week - 1 for week in weeks])
    positions = np.minimum(positions, 51)
    trend = 1.0 + product.trend_per_year * weeks / 52
    season = season_multiplier(product.season, positions) if product.season else np.ones(tenant.weeks)
    expected = product.level * trend * season
    if tenant.spike and tenant.spike[0] == product.product_id:
        expected[tenant.spike[1] : tenant.spike[1] + 2] *= tenant.spike[2]
    return expected


def _demand_rows(tenant: PlantedTenant, rng: np.random.Generator) -> list[tuple[object, ...]]:
    """Daily demand rows: Poisson weekly quantities spread over the days of the week by their weights."""
    rows: list[tuple[object, ...]] = []
    for product in tenant.products:
        weekly = rng.poisson(_expected(tenant, product))
        for week, quantity in enumerate(weekly):
            if quantity == 0:
                continue
            per_day = rng.multinomial(int(quantity), WEEKDAY_WEIGHTS)
            monday = tenant.first_monday + timedelta(weeks=week)
            for weekday, units in enumerate(per_day):
                if units:
                    rows.append((tenant.tenant_id, product.product_id, product.unit, monday + timedelta(days=weekday),
                                 int(units) * 1_000))
    return rows


def _product_rows(tenant: PlantedTenant) -> list[tuple[object, ...]]:
    return [(tenant.tenant_id, product.product_id, product.unit, product.cost_pesos * PESO_E6, True, False,
             tenant.first_monday) for product in tenant.products]


def _prices(tenant: PlantedTenant) -> dict[str, int]:
    """Price before VAT in cents: cost plus 35 %, except the drill and its bits, sold at 5 % over cost."""
    low = set(BELOW_MARGIN_PAIR)
    return {product.product_id: product.cost_pesos * (105 if product.product_id in low else 135)
            for product in tenant.products}


def _basket_rows(tenant: PlantedTenant, rng: np.random.Generator) -> list[tuple[object, ...]]:
    """Tickets of the last 180 days: each one has a planted pair or not, plus random other products."""
    prices = _prices(tenant)
    catalog = [product.product_id for product in tenant.products]
    pair_shares = np.array([share for *_, share in COMBO_PAIRS])
    end = tenant.first_monday + timedelta(weeks=tenant.weeks)
    rows: list[tuple[object, ...]] = []
    for number in range(BASKETS):
        day = end - timedelta(days=int(rng.integers(1, BASKET_DAYS + 1)))
        draw = rng.random()
        items: set[str] = set()
        cumulative = np.cumsum(pair_shares)
        chosen = int(np.searchsorted(cumulative, draw, side="right"))
        if chosen < len(COMBO_PAIRS):
            items.update(COMBO_PAIRS[chosen][:2])
        for _ in range(int(rng.integers(1, 3))):
            items.add(catalog[int(rng.integers(0, len(catalog)))])
        for product_id in sorted(items):
            rows.append((tenant.tenant_id, f"{tenant.tenant_id}-sale-{number:05d}", product_id, "piece", day, 1_000,
                         prices[product_id]))
    return rows


def _truth(tenants: Sequence[PlantedTenant]) -> dict[str, Any]:
    """What a perfect analysis would answer, measured on the noise-free expected demand with the same definitions."""
    seasons: dict[str, Any] = {}
    for tenant in tenants:
        planted = {}
        for product in tenant.products:
            if product.season is None:
                continue
            profile = annual_profile(_expected(tenant, product))
            planted[product.product_id] = None if profile is None else {
                "peak_start_week": int(_iso_week_of(tenant, profile.peak_start)),
                "lead_weeks": profile.lead_weeks,
            }
        seasons[tenant.tenant_id] = {
            "weeks": tenant.weeks,
            "enough_history": tenant.weeks >= 104,
            "seasonal_products": planted,
            "busiest_weekday": "saturday",
        }
    return {
        "eval_set": EVAL_SET_VERSION,
        "seasons": seasons,
        "combos": {
            "tenant_id": BASKET_TENANT,
            "expected_pairs": [sorted(pair[:2]) for pair in COMBO_PAIRS if tuple(pair[:2]) != BELOW_MARGIN_PAIR],
            "below_margin_pairs": [sorted(BELOW_MARGIN_PAIR)],
        },
    }


def _iso_week_of(tenant: PlantedTenant, position: int | None) -> int:
    """ISO week (1 to 52) of a position of the last whole cycles of a tenant's history."""
    cycles = tenant.weeks // 52
    origin = tenant.first_monday + timedelta(weeks=tenant.weeks - cycles * 52 + (position or 0))
    return origin.isocalendar().week


def generate(target: Path) -> None:
    """Write the evaluation set to a folder.

    Args:
        target: The version folder, for example `data/v1`; created when missing.
    """
    rng = np.random.default_rng(SEED)
    demand, products, baskets = [], [], []
    for tenant in TENANTS:
        demand += _demand_rows(tenant, rng)
        products += _product_rows(tenant)
        if tenant.tenant_id == BASKET_TENANT:
            baskets += _basket_rows(tenant, rng)
    target.mkdir(parents=True, exist_ok=True)
    pl.DataFrame(demand, schema=DEMAND_SCHEMA, orient="row").write_csv(target / "demand.csv")
    pl.DataFrame(products, schema=PRODUCT_SCHEMA, orient="row").write_csv(target / "products.csv")
    pl.DataFrame(baskets, schema=BASKET_SCHEMA, orient="row").write_csv(target / "baskets.csv")
    # New lines are written as LF on every system, so the bytes match the committed files everywhere.
    with (target / "truth.json").open("w", encoding="utf-8", newline="\n") as file:
        file.write(json.dumps(_truth(TENANTS), indent=2, sort_keys=True) + "\n")


def main(arguments: Sequence[str] | None = None) -> int:
    """Write the evaluation set; only run it to create a new version.

    Args:
        arguments: The command line without the program name.

    Returns:
        0.
    """
    parser = argparse.ArgumentParser(description="Write the synthetic evaluation set of the suggestions.")
    parser.add_argument("--target", type=Path, default=DATA_DIR / EVAL_SET_VERSION)
    generate(parser.parse_args(arguments).target)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
