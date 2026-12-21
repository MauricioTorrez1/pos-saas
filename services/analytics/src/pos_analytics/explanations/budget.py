"""Daily limits of requests and tokens per business, so a bug or a loop can never run up the bill (ADR 0119).

A request is reserved before it is sent and its tokens are added when the answer arrives, so the limit is checked
before spending. The day is the local day of the store. The counters are kept per process, or in files when a cache
folder is configured, which is enough for the single instance the service runs today.
"""

import json
import threading
from collections.abc import Callable
from dataclasses import dataclass
from datetime import date
from pathlib import Path
from typing import Protocol

from .cache import tenant_folder


@dataclass(frozen=True)
class DailyLimits:
    """How much one business may spend in a day.

    Attributes:
        max_requests: Requests to the model per day.
        max_tokens: Tokens per day, input, output and cache together.
    """

    max_requests: int = 100
    max_tokens: int = 150_000

    def __post_init__(self) -> None:
        """Refuse negative limits; zero turns the model off."""
        if self.max_requests < 0 or self.max_tokens < 0:
            raise ValueError("the daily limits cannot be negative")


@dataclass
class Usage:
    """What a business spent in a day."""

    requests: int = 0
    tokens: int = 0


class UsageStore(Protocol):
    """Where the daily usage is kept."""

    def read(self, tenant_id: str, day: date) -> Usage:
        """Return the usage of a business on a day; zero when there is none."""
        ...

    def write(self, tenant_id: str, day: date, usage: Usage) -> None:
        """Store the usage of a business on a day."""
        ...


class MemoryUsageStore:
    """Usage kept in memory."""

    def __init__(self) -> None:
        """Start with no usage."""
        self._usage: dict[tuple[str, date], Usage] = {}

    def read(self, tenant_id: str, day: date) -> Usage:
        """Return a copy of the usage."""
        usage = self._usage.get((tenant_id, day), Usage())
        return Usage(usage.requests, usage.tokens)

    def write(self, tenant_id: str, day: date, usage: Usage) -> None:
        """Store the usage."""
        self._usage[(tenant_id, day)] = Usage(usage.requests, usage.tokens)


class FileUsageStore:
    """Usage kept in one small JSON file per business and day, so the command line respects the limit across runs."""

    def __init__(self, root: Path) -> None:
        """Point at the cache folder.

        Args:
            root: The folder of `EXPLANATIONS_CACHE_DIR`; files go under `usage/`.
        """
        self._root = root

    def read(self, tenant_id: str, day: date) -> Usage:
        """Return the usage, or zero when the file is missing or unreadable."""
        try:
            data = json.loads(self._path(tenant_id, day).read_text(encoding="utf-8"))
            return Usage(int(data["requests"]), int(data["tokens"]))
        except (OSError, ValueError, KeyError, TypeError):
            return Usage()

    def write(self, tenant_id: str, day: date, usage: Usage) -> None:
        """Store the usage."""
        path = self._path(tenant_id, day)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps({"requests": usage.requests, "tokens": usage.tokens}), encoding="utf-8")

    def _path(self, tenant_id: str, day: date) -> Path:
        return self._root / "usage" / tenant_folder(tenant_id) / f"{day.isoformat()}.json"


class DailyBudget:
    """Counts the requests and tokens of each business per day and says whether one more request is allowed."""

    def __init__(self, limits: DailyLimits, store: UsageStore, today: Callable[[], date] = date.today) -> None:
        """Create the budget.

        Args:
            limits: The daily limits of every business.
            store: Where the counters live.
            today: The current local day; tests pass a fixed one.
        """
        self._limits = limits
        self._store = store
        self._today = today
        self._lock = threading.Lock()

    def try_reserve(self, tenant_id: str) -> bool:
        """Reserve one request of a business if its limits allow it.

        Args:
            tenant_id: The business.

        Returns:
            True when the request may be sent and was counted; False when a limit was reached.
        """
        with self._lock:
            day = self._today()
            usage = self._store.read(tenant_id, day)
            if usage.requests >= self._limits.max_requests or usage.tokens >= self._limits.max_tokens:
                return False
            usage.requests += 1
            self._store.write(tenant_id, day, usage)
            return True

    def record_tokens(self, tenant_id: str, tokens: int) -> None:
        """Add the tokens an answer was billed for.

        Args:
            tenant_id: The business.
            tokens: Input, output and cache tokens of the answer.
        """
        with self._lock:
            day = self._today()
            usage = self._store.read(tenant_id, day)
            usage.tokens += max(tokens, 0)
            self._store.write(tenant_id, day, usage)

    def usage(self, tenant_id: str) -> Usage:
        """Return what a business has spent today."""
        with self._lock:
            return self._store.read(tenant_id, self._today())
