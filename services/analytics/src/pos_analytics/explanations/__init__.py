"""Short explanations in Mexican Spanish of each suggestion of the analyses, written by Claude or a template (F5-07, ADR 0119).

The model only phrases figures this service already computed; every number it writes is checked against them, and any
answer with a number that is not there is replaced by a deterministic template. Without `ANTHROPIC_API_KEY` the
templates are used and the service still costs nothing.
"""

from .explainer import Explainer, default_explainer, explain
from .suggestion import Explanation, Suggestion

__all__ = ["Explainer", "Explanation", "Suggestion", "default_explainer", "explain"]
