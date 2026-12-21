"""What is explained and what comes back, plus the Spanish formatting of every figure the owner reads.

Figures are written once, here, as the owner will read them ("$1,234.50", "2.5 kg", "3 de octubre de 2026"). The
model and the templates receive those same strings, so a correct answer can only repeat them.
"""

from datetime import date
from decimal import ROUND_HALF_UP, Decimal
from typing import Final, Literal

from pydantic import BaseModel, ConfigDict, Field

type SuggestionKind = Literal["slow_mover", "abc", "forecast"]
type ReasonCode = Literal[
    "never_sold",
    "no_sale_in_window",
    "abc_a",
    "abc_b",
    "abc_c",
    "abc_missing_cost",
    "forecast_range",
    "forecast_point",
    "forecast_no_demand",
]
type ExplanationSource = Literal["model", "template"]

MAX_NAME_LENGTH: Final = 120
GENERIC_PRODUCT_NAME: Final = "Este producto"

_MONTHS: Final = (
    "enero", "febrero", "marzo", "abril", "mayo", "junio",
    "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre",
)
_UNIT_WORDS: Final[dict[str, tuple[str, str]]] = {
    "piece": ("pieza", "piezas"),
    "meter": ("m", "m"),
    "kilogram": ("kg", "kg"),
    "liter": ("L", "L"),
}


class Suggestion(BaseModel):
    """One suggestion to explain: a product, why it was flagged, and the figures behind it.

    Attributes:
        tenant_id: The business, used only for its daily limits and its cache folder. It is never sent to the model.
        kind: Which analysis produced it.
        reason_code: Why the analysis flagged the product.
        product_name: The name the owner gave the product; the only text about the product that is sent.
        facts: The figures, already written as the owner reads them, keyed by a stable English name.
        wants_post: Whether a short social-media post is also wanted (only promotion candidates).
    """

    model_config = ConfigDict(frozen=True)

    tenant_id: str = Field(min_length=1)
    kind: SuggestionKind
    reason_code: ReasonCode
    product_name: str = Field(min_length=1, max_length=MAX_NAME_LENGTH)
    facts: dict[str, str]
    wants_post: bool = False


class Explanation(BaseModel):
    """The explanation of one suggestion.

    Attributes:
        reason_code: The reason code it explains.
        text: Two or three sentences in Mexican Spanish for the owner.
        post: A short social-media post when it was wanted, else null.
        source: `model` when Claude wrote it and every figure checked out, `template` otherwise.
        model: The model id when `source` is `model`.
        fallback_reason: Why the template was used (`no_api_key`, `daily_limit`, `invalid_figures`, ...), else null.
        cached: Whether it came from the cache instead of a new request.
        facts: The figures it was built from.
    """

    reason_code: ReasonCode
    text: str
    post: str | None
    source: ExplanationSource
    model: str | None = None
    fallback_reason: str | None = None
    cached: bool = False
    facts: dict[str, str]


def clean_name(name: str | None) -> str:
    """Make a product name safe to show and send: one line, trimmed, and at most 120 characters.

    Args:
        name: The name in the register, or None when it is unknown.

    Returns:
        The cleaned name, or "Este producto" when there is none.
    """
    text = " ".join((name or "").split())
    return text[:MAX_NAME_LENGTH] if text else GENERIC_PRODUCT_NAME


def money(cents: int) -> str:
    """Write integer cents as pesos, such as `$1,234.50` or `-$12.00`."""
    sign = "-" if cents < 0 else ""
    pesos, rest = divmod(abs(cents), 100)
    return f"{sign}${pesos:,}.{rest:02d}"


def unit_cost(cost_e6: int) -> str:
    """Write a cost in millionths of a peso as pesos, rounded half up to the cent."""
    cents = (Decimal(cost_e6) / Decimal(10_000)).quantize(Decimal(1), rounding=ROUND_HALF_UP)
    return money(int(cents))


def quantity(milli: int, unit: str) -> str:
    """Write a quantity in thousandths with its unit, without trailing zeros: `3 piezas`, `2.5 kg`, `1 pieza`."""
    value = Decimal(milli) / Decimal(1000)
    text = format(value.normalize(), "f") if value != value.to_integral() else str(int(value))
    singular, plural = _UNIT_WORDS.get(unit, (unit, unit))
    return f"{text} {singular if value == 1 else plural}"


def long_date(day: date | str) -> str:
    """Write a day as `3 de octubre de 2026`; ISO text is accepted."""
    value = date.fromisoformat(day) if isinstance(day, str) else day
    return f"{value.day} de {_MONTHS[value.month - 1]} de {value.year}"


def percent(value: float) -> str:
    """Write a share as `12.35 %`, with at most two decimals."""
    return f"{_trimmed(value, 2)} %"


def decimal_text(value: float, places: int) -> str:
    """Write a decimal with at most `places` decimals and no trailing zeros."""
    return _trimmed(value, places)


def _trimmed(value: float, places: int) -> str:
    rounded = Decimal(str(value)).quantize(Decimal(1).scaleb(-places), rounding=ROUND_HALF_UP)
    text = format(rounded, "f")
    return text.rstrip("0").rstrip(".") if "." in text else text
