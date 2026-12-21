"""Turn the `--source` of a command, or `ANALYTICS_SOURCE`, into one of the three adapters (ADR 0119).

- `postgres://user@host:port/db`: the core's PostgreSQL, with the password in `ANALYTICS_DB_PASSWORD`.
- `duckdb:///path/warehouse.duckdb`, or a path ending in `.duckdb`: the dbt marts.
- Any other path: a copy of the register database (`pos.db`).
"""

from collections.abc import Mapping
from pathlib import Path

from .mart_source import DUCKDB_SCHEME, DbtMartSource
from .postgres_source import POSTGRES_SCHEMES, PostgresSalesSource
from .sources import RegisterSqliteSource, SourceError

AnySource = RegisterSqliteSource | PostgresSalesSource | DbtMartSource


def open_source(spec: str, environ: Mapping[str, str] | None = None) -> AnySource:
    """Pick the adapter a source specification names.

    Args:
        spec: A `postgres://` URL, a `duckdb://` URL or `.duckdb` path, or the path of a register database.
        environ: Where a password is read from; the process environment when omitted.

    Returns:
        The adapter. Nothing is opened until a frame is read.

    Raises:
        SourceError: When the specification is empty, or a URL carries a password.
    """
    text = spec.strip()
    if not text:
        raise SourceError("no source was given")
    scheme = text.split("://", 1)[0].lower() if "://" in text else ""
    if scheme in POSTGRES_SCHEMES:
        return PostgresSalesSource.from_url(text, environ)
    if text.startswith(DUCKDB_SCHEME):
        return DbtMartSource(Path(text.removeprefix(DUCKDB_SCHEME)))
    if text.endswith(".duckdb"):
        return DbtMartSource(Path(text))
    return RegisterSqliteSource(Path(text))
