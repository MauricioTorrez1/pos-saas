"""Demand forecast per tenant (F5-10, ADR 0114).

The same versioned code trains one model per business, reading only that business's sales. Baselines are always
computed; a gradient boosting challenger replaces them in a product segment only when it wins the backtest.
"""

PIPELINE_VERSION = "1.0.0"
