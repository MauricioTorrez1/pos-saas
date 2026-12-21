"""Read the names of a business's products, the only text about a product that an explanation sends.

The analyses work with product ids; the owner reads names. This reads them from the same read-only copy of the
register database the analyses use, filtered by business.
"""

from pathlib import Path
from typing import Protocol

import duckdb

from pos_analytics.forecast.sources import SourceError

from .suggestion import clean_name

_NAMES_SQL = """
SELECT p.id, p.name
FROM reg.product p
WHERE p.tenant_id = $tenant AND p.id IN (SELECT unnest($ids))
"""


class NameSource(Protocol):
    """Anything that can name the products of one business."""

    def names(self, tenant_id: str, product_ids: list[str]) -> dict[str, str]:
        """Return the cleaned name of each product found; unknown ids are left out."""
        ...


class NoNames:
    """A name source that knows no names, for when no register database is configured."""

    def names(self, tenant_id: str, product_ids: list[str]) -> dict[str, str]:
        """Return no names."""
        return {}


class RegisterProductNames:
    """Reads product names from a copy of the register's SQLite database, read-only."""

    def __init__(self, path: Path) -> None:
        """Point at the register database.

        Args:
            path: The SQLite file, usually the one named by `ANALYTICS_REGISTER_DB`.
        """
        self._path = path

    def names(self, tenant_id: str, product_ids: list[str]) -> dict[str, str]:
        """Read the names of some products of one business.

        Args:
            tenant_id: The business; products of any other business are never read.
            product_ids: The products to name.

        Returns:
            The cleaned name per product id.

        Raises:
            SourceError: When the file is missing or is not a register database.
        """
        if not product_ids:
            return {}
        if not self._path.is_file():
            raise SourceError(f"the register database does not exist: {self._path.name}")
        with duckdb.connect() as connection:
            try:
                connection.execute("ATTACH ? AS reg (TYPE sqlite, READ_ONLY)", [str(self._path)])
                rows = connection.execute(_NAMES_SQL, {"tenant": tenant_id, "ids": product_ids}).fetchall()
            except duckdb.Error as error:
                raise SourceError("the product names could not be read") from error
        return {str(product_id): clean_name(name) for product_id, name in rows}
