"""Check that every figure in a text is one the analysis gave: the guard against invented numbers (ADR 0119).

A figure is any run of digits, with its thousands separators and decimals. `$1,234.50`, `1234.5` and `1,234.500` are
the same figure, and `2.5` and `2.500` too, so the model may drop trailing zeros or the thousands comma but never
change a value. Numbers written as words ("noventa") are refused outright, because they cannot be compared.
"""

import re
from collections.abc import Iterable
from decimal import Decimal, InvalidOperation
from typing import Final

from .suggestion import Suggestion

_NUMBER: Final = re.compile(r"\d+(?:[.,]\d+)*")
_WORD: Final = re.compile(r"[a-záéíóúüñ]+", re.IGNORECASE)
_SPELLED_NUMBERS: Final = frozenset(
    {
        "dos", "tres", "cuatro", "cinco", "seis", "siete", "ocho", "nueve", "diez", "once", "doce", "trece",
        "catorce", "quince", "dieciséis", "dieciseis", "diecisiete", "dieciocho", "diecinueve", "veinte", "treinta",
        "cuarenta", "cincuenta", "sesenta", "setenta", "ochenta", "noventa", "cien", "ciento", "doscientos",
        "trescientos", "quinientos", "mil", "millón", "millon", "millones", "docena", "docenas", "decena", "decenas",
        "centena", "centenas", "doble", "triple", "mitad",
    }
)


def parse_figure(token: str) -> Decimal | None:
    """Read one figure written the Mexican way: comma for thousands, period for decimals.

    A lone comma followed by one or two digits is read as a decimal comma, so `2,5` is 2.5; with three digits it is a
    thousands separator, so `1,234` is 1234.

    Args:
        token: Digits with optional separators, such as `1,234.50`.

    Returns:
        The value, or None when the token is not a number.
    """
    if "," in token and "." not in token:
        groups = token.split(",")
        if len(groups) == 2 and len(groups[1]) < 3:
            token = token.replace(",", ".")
        else:
            token = token.replace(",", "")
    elif "." in token and token.count(".") > 1:
        token = token.replace(".", "")
    else:
        token = token.replace(",", "")
    try:
        return Decimal(token)
    except InvalidOperation:
        return None


def figures_in(text: str) -> list[Decimal]:
    """List the figures of a text, in order.

    Args:
        text: Any text.

    Returns:
        Each figure as a decimal.
    """
    return [value for token in _NUMBER.findall(text) if (value := parse_figure(token)) is not None]


def allowed_figures(suggestion: Suggestion) -> set[Decimal]:
    """Gather the figures a text about a suggestion may contain: those of its facts and of the product name.

    The name counts because it often carries sizes ("Broca 1/4", "Cable calibre 12").

    Args:
        suggestion: What is explained.

    Returns:
        The allowed values.
    """
    texts: Iterable[str] = [suggestion.product_name, *suggestion.facts.values()]
    return {value for text in texts for value in figures_in(text)}


def unsupported_figures(text: str, allowed: set[Decimal]) -> list[str]:
    """Find what in a text is not backed by the facts: unknown figures and numbers written as words.

    Args:
        text: The explanation or the post.
        allowed: The figures of `allowed_figures`.

    Returns:
        The offending pieces of text; empty when the text only repeats known figures.
    """
    offending = [token for token in _NUMBER.findall(text) if parse_figure(token) not in allowed]
    offending += [word for word in _WORD.findall(text) if word.lower() in _SPELLED_NUMBERS]
    return offending
