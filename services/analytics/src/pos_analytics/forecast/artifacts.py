"""Where the models and forecasts of each tenant live: `<root>/tenants/<tenant_id>/<model_version>/`.

Each tenant has its own folder and a `latest.json` that names its published version. Nothing of one tenant is ever
written to, or read from, the folder of another.
"""

import json
import os
import re
import tempfile
from pathlib import Path
from typing import Any, Final

TENANT_ID_PATTERN: Final = re.compile(r"[A-Za-z0-9][A-Za-z0-9_-]{0,63}")
METADATA_FILE: Final = "metadata.json"
FORECAST_FILE: Final = "forecast.json"
CHALLENGER_FILE: Final = "challenger.joblib"
LATEST_FILE: Final = "latest.json"


class InvalidTenantError(ValueError):
    """The tenant id could be read as a path, so it is refused."""


def tenant_dir(root: Path, tenant_id: str) -> Path:
    """Return the folder of one tenant, refusing any id that could escape it.

    Args:
        root: The artifact root of the service.
        tenant_id: Letters, digits, `-` and `_`, up to 64 characters (a UUID fits).

    Returns:
        `<root>/tenants/<tenant_id>`.

    Raises:
        InvalidTenantError: For any other id.
    """
    if not TENANT_ID_PATTERN.fullmatch(tenant_id):
        raise InvalidTenantError("the tenant id must be letters, digits, '-' or '_'")
    return root / "tenants" / tenant_id


def publish(root: Path, tenant_id: str, model_version: str, documents: dict[str, Any]) -> Path:
    """Write a version of a tenant's model, then point `latest.json` at it.

    The pointer is written last and atomically, so a reader sees the old version or the new one, never half of one.

    Args:
        root: The artifact root.
        tenant_id: The tenant the version belongs to.
        model_version: Name of the version folder.
        documents: File name to JSON content, for example `metadata.json` and `forecast.json`.

    Returns:
        The folder of the new version, where the caller may add the model file before calling this.
    """
    version_dir = version_path(root, tenant_id, model_version)
    version_dir.mkdir(parents=True, exist_ok=True)
    for name, content in documents.items():
        _write_json_atomically(version_dir / name, content)
    _write_json_atomically(tenant_dir(root, tenant_id) / LATEST_FILE, {"model_version": model_version})
    return version_dir


def version_path(root: Path, tenant_id: str, model_version: str) -> Path:
    """Return the folder of one version of a tenant's model.

    Args:
        root: The artifact root.
        tenant_id: The tenant.
        model_version: The version, as `latest.json` or the metadata names it.

    Returns:
        The folder, which may not exist yet.

    Raises:
        InvalidTenantError: When the tenant id or the version could escape the tenant's folder.
    """
    if not TENANT_ID_PATTERN.fullmatch(model_version):
        raise InvalidTenantError("the model version must be letters, digits, '-' or '_'")
    return tenant_dir(root, tenant_id) / model_version


def latest_version_dir(root: Path, tenant_id: str) -> Path | None:
    """Find the published version of a tenant.

    Args:
        root: The artifact root.
        tenant_id: The tenant.

    Returns:
        Its folder, or `None` when the tenant was never trained.
    """
    pointer = tenant_dir(root, tenant_id) / LATEST_FILE
    if not pointer.is_file():
        return None
    model_version = read_json(pointer).get("model_version")
    if not isinstance(model_version, str):
        return None
    return version_path(root, tenant_id, model_version)


def read_json(path: Path) -> dict[str, Any]:
    """Read a JSON document written by this module.

    Args:
        path: The file.

    Returns:
        Its content.
    """
    return json.loads(path.read_text(encoding="utf-8"))


def _write_json_atomically(path: Path, content: Any) -> None:
    """Write JSON to a temporary file of the same folder and rename it over the target."""
    path.parent.mkdir(parents=True, exist_ok=True)
    handle, temporary = tempfile.mkstemp(dir=path.parent, prefix=f".{path.name}.", suffix=".tmp")
    try:
        with os.fdopen(handle, "w", encoding="utf-8") as file:
            json.dump(content, file, ensure_ascii=False, indent=2, sort_keys=True)
        os.replace(temporary, path)
    except BaseException:
        Path(temporary).unlink(missing_ok=True)
        raise
