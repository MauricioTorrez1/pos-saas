"""Explanations kept by a hash of their facts, so running an analysis again never pays twice for the same text.

Only explanations written by the model are kept: a template costs nothing, and keeping it would stop the model from
being tried once a key is set or the daily limit resets. Each business has its own folder, named by a hash of its id
so that no id ever becomes a path.
"""

import hashlib
import json
import os
import threading
from pathlib import Path
from typing import Any, Protocol

from .suggestion import Suggestion


def facts_key(suggestion: Suggestion, model: str, prompt_version: str) -> str:
    """Hash everything that decides the answer: the facts, the product name, the model and the prompt.

    The business is left out on purpose; it only decides the folder.

    Args:
        suggestion: What is explained.
        model: The model id.
        prompt_version: The version of the instructions; a new one invalidates old explanations.

    Returns:
        A SHA-256 in hexadecimal.
    """
    payload = {
        "prompt_version": prompt_version,
        "model": model,
        "kind": suggestion.kind,
        "reason_code": suggestion.reason_code,
        "product_name": suggestion.product_name,
        "facts": suggestion.facts,
        "wants_post": suggestion.wants_post,
    }
    canonical = json.dumps(payload, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def tenant_folder(tenant_id: str) -> str:
    """Name the folder of a business without using its id as a path."""
    return hashlib.sha256(tenant_id.encode("utf-8")).hexdigest()[:32]


class ExplanationCache(Protocol):
    """Where explanations written by the model are kept."""

    def get(self, tenant_id: str, key: str) -> dict[str, Any] | None:
        """Return the stored answer of a business for a key, or None."""
        ...

    def put(self, tenant_id: str, key: str, answer: dict[str, Any]) -> None:
        """Store an answer of a business under a key."""
        ...


class MemoryExplanationCache:
    """A cache that lives as long as the process; for tests and short runs."""

    def __init__(self) -> None:
        """Start empty."""
        self._answers: dict[tuple[str, str], dict[str, Any]] = {}
        self._lock = threading.Lock()

    def get(self, tenant_id: str, key: str) -> dict[str, Any] | None:
        """Return the stored answer, or None."""
        with self._lock:
            return self._answers.get((tenant_id, key))

    def put(self, tenant_id: str, key: str, answer: dict[str, Any]) -> None:
        """Store an answer."""
        with self._lock:
            self._answers[(tenant_id, key)] = dict(answer)


class FileExplanationCache:
    """A cache of JSON files under a folder, one per answer, that survives restarts and runs of the command line."""

    def __init__(self, root: Path) -> None:
        """Point at the folder; it is created on the first write.

        Args:
            root: The cache folder, from `EXPLANATIONS_CACHE_DIR`.
        """
        self._root = root

    def get(self, tenant_id: str, key: str) -> dict[str, Any] | None:
        """Return the stored answer, or None when it is missing or unreadable."""
        path = self._path(tenant_id, key)
        try:
            answer = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return None
        return answer if isinstance(answer, dict) else None

    def put(self, tenant_id: str, key: str, answer: dict[str, Any]) -> None:
        """Store an answer, writing a temporary file first so a reader never sees half of it."""
        path = self._path(tenant_id, key)
        path.parent.mkdir(parents=True, exist_ok=True)
        temporary = path.with_name(f"{path.name}.{os.getpid()}.{threading.get_ident()}.tmp")
        temporary.write_text(json.dumps(answer, ensure_ascii=False), encoding="utf-8")
        temporary.replace(path)

    def _path(self, tenant_id: str, key: str) -> Path:
        return self._root / "answers" / tenant_folder(tenant_id) / f"{key}.json"
