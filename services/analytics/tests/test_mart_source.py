"""F5-02: the dbt marts as a third source (ADR 0119). dbt itself runs in Docker; here the marts are written by hand."""

from datetime import date
from pathlib import Path

import duckdb
import pytest

from pos_analytics.forecast.mart_source import DbtMartSource
from pos_analytics.forecast.sources import DEMAND_SCHEMA, PRODUCT_SCHEMA, SOLD_SCHEMA, SourceError


def warehouse(path: Path) -> Path:
    """A warehouse with the two marts the source reads, for two tenants."""
    with duckdb.connect(str(path)) as connection:
        connection.execute(
            """
            CREATE TABLE fct_product_daily_sales (tenant_id VARCHAR, product_id VARCHAR, product_key VARCHAR, unit VARCHAR,
                day DATE, product_day_key VARCHAR, sales_count BIGINT, quantity_milli BIGINT, revenue_cents BIGINT);
            INSERT INTO fct_product_daily_sales VALUES
                ('a', 'p1', 'a|p1', 'piece', DATE '2026-03-02', 'k1', 2, 3000, 350),
                ('a', 'p2', 'a|p2', 'meter', DATE '2026-03-03', 'k2', 1, 1500, 4500),
                ('b', 'p9', 'b|p9', 'piece', DATE '2026-03-02', 'k3', 1, 1000, 7);
            CREATE TABLE dim_product (tenant_id VARCHAR, product_id VARCHAR, product_key VARCHAR, name VARCHAR, unit VARCHAR,
                status VARCHAR, is_active BOOLEAN, created_day DATE, first_sale_day DATE, last_sale_day DATE);
            INSERT INTO dim_product VALUES
                ('a', 'p1', 'a|p1', 'Taladro', 'piece', 'active', true, DATE '2026-02-20', NULL, NULL),
                ('b', 'p9', 'b|p9', 'Sierra', 'piece', 'active', true, DATE '2026-02-20', NULL, NULL);
            """
        )
    return path


def test_the_marts_give_the_frames_of_one_tenant(tmp_path: Path) -> None:
    source = DbtMartSource(warehouse(tmp_path / "warehouse.duckdb"))

    sold = source.sold_lines("a")
    demand = source.daily_demand("a")
    products = source.products("a")

    assert sold.schema == SOLD_SCHEMA and demand.schema == DEMAND_SCHEMA and products.schema == PRODUCT_SCHEMA
    assert sold.rows() == [("a", "p1", "piece", date(2026, 3, 2), 3000, 350), ("a", "p2", "meter", date(2026, 3, 3), 1500, 4500)]
    assert set(demand["tenant_id"]) == {"a"}
    assert products["unit_cost_e6"].to_list() == [None]  # the marts carry no cost yet: never zero
    assert source.daily_demand("b").height == 1


def test_the_marts_refuse_to_give_a_ledger_they_do_not_have(tmp_path: Path) -> None:
    with pytest.raises(SourceError, match="no inventory ledger"):
        DbtMartSource(warehouse(tmp_path / "warehouse.duckdb")).stock_movements("a")


def test_a_missing_or_empty_warehouse_is_a_source_error(tmp_path: Path) -> None:
    with pytest.raises(SourceError, match="does not exist"):
        DbtMartSource(tmp_path / "missing.duckdb").daily_demand("a")
    duckdb.connect(str(tmp_path / "empty.duckdb")).close()
    with pytest.raises(SourceError, match="dbt build"):
        DbtMartSource(tmp_path / "empty.duckdb").daily_demand("a")
