"""The minimum-margin filter of a suggestion (F5-06, ADR 0134).

Margin is what is left of the price before VAT after the cost, as a share of that price, the same definition the
register uses. Everything is integer cents and basis points (ADR 0011): 2,000 bp is 20 %.

A suggestion that needs a cost and has none is never valued at zero: its status says the cost is unknown, and the
caller leaves it out or shows it flagged.
"""

from dataclasses import dataclass
from enum import StrEnum
from typing import Final

BP_PER_UNIT: Final = 10_000
MAX_MIN_MARGIN_BP: Final = 9_000


class MarginStatus(StrEnum):
    """Whether a suggestion respects the owner's minimum margin."""

    OK = "ok"
    BELOW_MINIMUM = "below_minimum"
    UNKNOWN_COST = "unknown_cost"


@dataclass(frozen=True)
class MarginCheck:
    """How a price stands against the owner's minimum margin.

    Attributes:
        status: `ok`, `below_minimum` or `unknown_cost`.
        margin_bp: Current margin in basis points, or None without a cost or a price.
        min_price_cents: Lowest price before VAT that still keeps the minimum margin, or None without a cost.
        max_discount_cents: How much the price may drop and still keep the minimum; 0 unless the status is `ok`.
        max_discount_bp: The same discount as a share of the price, rounded down so it never breaks the minimum.
    """

    status: MarginStatus
    margin_bp: int | None
    min_price_cents: int | None
    max_discount_cents: int
    max_discount_bp: int


def validate_min_margin(min_margin_bp: int) -> int:
    """Check the owner's minimum margin.

    Args:
        min_margin_bp: The minimum in basis points.

    Returns:
        The same value.

    Raises:
        ValueError: When it is below 0 or above 90 %.
    """
    if not 0 <= min_margin_bp <= MAX_MIN_MARGIN_BP:
        raise ValueError(f"the minimum margin must be between 0 and {MAX_MIN_MARGIN_BP} basis points")
    return min_margin_bp


def margin_basis_points(price_cents: int, cost_cents: int) -> int | None:
    """Work out the margin of a price before VAT, rounded half away from zero.

    Args:
        price_cents: Price before VAT.
        cost_cents: Cost of what is sold at that price.

    Returns:
        The margin in basis points (negative below cost), or None when the price is not positive.
    """
    if price_cents <= 0:
        return None
    difference = price_cents - cost_cents
    rounded = (abs(difference) * BP_PER_UNIT * 2 + price_cents) // (price_cents * 2)
    return -rounded if difference < 0 else rounded


def check_margin(price_cents: int, cost_cents: int | None, min_margin_bp: int) -> MarginCheck:
    """Say whether a price keeps the minimum margin, and how far it could drop.

    The lowest price is the cost over (1 - minimum), rounded up to the cent so that it never ends a hair below the
    minimum; the exact limit counts as respecting it.

    Args:
        price_cents: Price before VAT of the suggestion.
        cost_cents: Its cost, or None when any part of it has no known cost.
        min_margin_bp: The owner's minimum margin in basis points.

    Returns:
        The status, the current margin and the room for a discount.
    """
    validate_min_margin(min_margin_bp)
    if cost_cents is None:
        return MarginCheck(MarginStatus.UNKNOWN_COST, None, None, 0, 0)
    divisor = BP_PER_UNIT - min_margin_bp
    min_price = -(-cost_cents * BP_PER_UNIT // divisor)
    margin = margin_basis_points(price_cents, cost_cents)
    if margin is None or price_cents < min_price:
        return MarginCheck(MarginStatus.BELOW_MINIMUM, margin, min_price, 0, 0)
    discount = price_cents - min_price
    return MarginCheck(MarginStatus.OK, margin, min_price, discount, discount * BP_PER_UNIT // price_cents)
