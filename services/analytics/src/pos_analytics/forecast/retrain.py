"""The weekly retraining of every business (F5-18, ADR 0124).

One run trains the forecast of each business named in the configuration, one after the other, with `train_tenant`
of F5-10: a business without enough weeks of history gets its baselines only (the challenger is not even trained)
and is reported as `insufficient_history`. A business that fails does not stop the others; the run fails at the end
so the scheduler shows it. Each business prints one line, as JSON that Cloud Logging reads as a structured entry.
"""

import json
import sys
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from datetime import date
from pathlib import Path
from typing import Any, TextIO

from .artifacts import InvalidTenantError
from .series import TenantMismatchError
from .sources import SalesSource, SourceError
from .training import TrainingConfig, train_tenant

TRAINED = "trained"
NO_SALES = "no_sales"
FAILED = "failed"


@dataclass(frozen=True)
class TenantRun:
    """How the training of one business went.

    Attributes:
        tenant_id: The business.
        status: `trained`, `no_sales` or `failed`.
        line: The one-line summary that was printed.
        fields: The same summary as fields, for the structured log.
    """

    tenant_id: str
    status: str
    line: str
    fields: dict[str, Any]


def parse_tenants(text: str) -> list[str]:
    """Read the businesses to train from a list separated by commas, spaces or new lines.

    Args:
        text: The list, as the environment or the command line gives it.

    Returns:
        The tenant ids in order, each once.
    """
    parts = text.replace(",", " ").split()
    return list(dict.fromkeys(part.strip() for part in parts if part.strip()))


def retrain_all(
    tenant_ids: Sequence[str],
    source: SalesSource,
    artifacts_root: Path,
    config: TrainingConfig | None = None,
    as_of: date | None = None,
    output: TextIO | None = None,
    train: Callable[..., Any] = train_tenant,
) -> list[TenantRun]:
    """Train every business and print one summary line for each.

    Args:
        tenant_ids: The businesses, in the order to train them.
        source: Where their sales come from; each one reads only its own.
        artifacts_root: Where each business publishes its versions and its `metadata.json`.
        config: Settings of every run; the defaults of `TrainingConfig` when omitted.
        as_of: The day of the run; after the last sale when omitted.
        output: Where the lines go; standard output when omitted.
        train: The training of one business; `train_tenant`, replaceable in tests.

    Returns:
        One result per business, in the same order.
    """
    stream = output or sys.stdout
    runs = []
    for tenant_id in tenant_ids:
        run = _train_one(tenant_id, source, artifacts_root, config, as_of, train)
        stream.write(json.dumps({"severity": "ERROR" if run.status == FAILED else "INFO", "message": run.line,
                                 **run.fields}, ensure_ascii=False) + "\n")
        stream.flush()
        runs.append(run)
    return runs


def _train_one(
    tenant_id: str, source: SalesSource, artifacts_root: Path, config: TrainingConfig | None, as_of: date | None,
    train: Callable[..., Any],
) -> TenantRun:
    try:
        result = train(tenant_id, source, artifacts_root, config, as_of=as_of)
    except ValueError as error:
        # train_tenant says so when the business has no sales at all.
        if "no sales" in str(error).lower():
            return _run(tenant_id, NO_SALES, {})
        return _run(tenant_id, FAILED, {"error": str(error)})
    except (SourceError, InvalidTenantError, TenantMismatchError, OSError) as error:
        return _run(tenant_id, FAILED, {"error": str(error)})
    return _run(tenant_id, TRAINED, _trained_fields(result.metadata))


def _trained_fields(metadata: dict[str, Any]) -> dict[str, Any]:
    """The figures a person checks: history, champion per segment and its backtest WAPE."""
    segments = {
        item["segment"]: {
            "champion": item["method"],
            "challenger_won": item["method"] == "challenger",
            "wape": item["challenger_wape"] if item["method"] == "challenger" else item["baseline_wape"],
            "reason": item["reason"],
        }
        for item in metadata["segments"]
    }
    return {
        "model_version": metadata["model_version"],
        "weeks": metadata["training_window"]["weeks"],
        "products": metadata["products"],
        "insufficient_history": metadata["insufficient_history"],
        "segments": segments,
    }


def _run(tenant_id: str, status: str, fields: dict[str, Any]) -> TenantRun:
    return TenantRun(tenant_id, status, _line(tenant_id, status, fields), {"tenant_id": tenant_id, "status": status, **fields})


def _line(tenant_id: str, status: str, fields: dict[str, Any]) -> str:
    """`forecast tenant=<id> status=trained weeks=30 insufficient_history=false smooth=challenger(wape=0.3100) ...`"""
    parts = [f"forecast tenant={tenant_id}", f"status={status}"]
    if status == TRAINED:
        parts += [f"version={fields['model_version']}", f"weeks={fields['weeks']}", f"products={fields['products']}",
                  f"insufficient_history={str(fields['insufficient_history']).lower()}"]
        for segment, decision in fields["segments"].items():
            wape = "n/a" if decision["wape"] is None else f"{decision['wape']:.4f}"
            parts.append(f"{segment}={decision['champion']}(wape={wape})")
    elif status == FAILED:
        parts.append(f"error={fields['error']!r}")
    return " ".join(parts)
