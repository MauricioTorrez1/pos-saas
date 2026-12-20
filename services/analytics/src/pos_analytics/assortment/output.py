"""Turn report frames into plain JSON rows, writing quantities with three decimals and days as ISO text."""

from datetime import date

import polars as pl

from .ledger import format_milli

_QUANTITY_COLUMNS = ("sold_milli", "stock_milli")


def frame_rows(frame: pl.DataFrame, limit: int | None = None) -> list[dict[str, object]]:
    """Convert the rows of a report to dictionaries ready for JSON.

    Every `*_milli` quantity also gets its text with three decimals (`stock_milli` 2500 adds `stock` "2.500").

    Args:
        frame: Rows of an ABC or slow-mover report.
        limit: Keep only the first rows when given.

    Returns:
        One dictionary per row.
    """
    rows = frame.head(limit) if limit is not None else frame
    result = []
    for row in rows.iter_rows(named=True):
        for column in _QUANTITY_COLUMNS:
            if column in row and row[column] is not None:
                row[column.removesuffix("_milli")] = format_milli(row[column])
        result.append({key: value.isoformat() if isinstance(value, date) else value for key, value in row.items()})
    return result
