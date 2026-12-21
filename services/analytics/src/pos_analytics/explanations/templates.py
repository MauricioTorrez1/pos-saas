"""Deterministic Spanish explanations, one per reason code: what the owner reads when the model is not used.

They only join the facts of the suggestion, so they never fail the figure check and cost nothing.
"""

from collections.abc import Callable, Mapping

from .suggestion import Suggestion

type _Facts = Mapping[str, str]


def render_template(suggestion: Suggestion) -> tuple[str, str | None]:
    """Write the explanation, and the post when it is wanted, from the facts alone.

    Args:
        suggestion: What is explained.

    Returns:
        The explanation and the post (None when no post was wanted).
    """
    text = _TEMPLATES[suggestion.reason_code](suggestion.product_name, suggestion.facts)
    return text, promotion_post(suggestion.product_name) if suggestion.wants_post else None


def promotion_post(name: str) -> str:
    """A social-media post that invites people to the store; it names no price, because the owner sets the promotion.

    Args:
        name: The product's name.

    Returns:
        A short post in Mexican Spanish.
    """
    return f"¿Andas buscando {name}? Lo tenemos disponible en la tienda. ¡Pásate por el tuyo!"


def _never_sold(name: str, facts: _Facts) -> str:
    text = f"{name} tiene {facts['stock']} en existencia y no se ha vendido en los {facts['days_known']} días que lleva en la caja."
    return text + " " + _tied_up_sentence(facts)


def _no_sale_in_window(name: str, facts: _Facts) -> str:
    since = facts.get("last_sale")
    text = f"{name} no se vende desde el {since} ({facts['days_since_last_sale']} días)" if since else f"{name} no se vende"
    text += f" y todavía tiene {facts['stock']} en existencia."
    return text + " " + _tied_up_sentence(facts)


def _tied_up_sentence(facts: _Facts) -> str:
    if "tied_up" in facts:
        return f"Ahí hay {facts['tied_up']} de dinero parado; una promoción puede ayudar a recuperarlo."
    return "No tiene costo capturado, así que no se sabe cuánto dinero está parado; captúralo para decidir mejor."


def _abc(label: str, advice: str) -> Callable[[str, _Facts], str]:
    def render(name: str, facts: _Facts) -> str:
        text = (
            f"{name} es clase {label}: aportó el {facts['share']} de la {facts['metric']} de los últimos "
            f"{facts['window_days']} días, con {facts['revenue']} de venta."
        )
        return f"{text} {advice}"

    return render


def _abc_missing_cost(name: str, facts: _Facts) -> str:
    return (
        f"{name} vendió {facts['revenue']} en los últimos {facts['window_days']} días, pero no tiene costo capturado y "
        "no se puede saber cuánto deja. Captura su costo para clasificarlo."
    )


def _forecast_range(name: str, facts: _Facts) -> str:
    return (
        f"Para la semana del {facts['week_start']} se esperan unas {facts['expected']} de {name}, normalmente entre "
        f"{facts['low']} y {facts['high']}. Revisa que tengas suficiente."
    )


def _forecast_point(name: str, facts: _Facts) -> str:
    return (
        f"Para la semana del {facts['week_start']} se esperan unas {facts['expected']} de {name}. Todavía no hay "
        "historia suficiente para dar un rango."
    )


def _forecast_no_demand(name: str, facts: _Facts) -> str:
    return f"Para la semana del {facts['week_start']} no se espera venta de {name}; no hace falta pedir más por ahora."


_TEMPLATES: dict[str, Callable[[str, _Facts], str]] = {
    "never_sold": _never_sold,
    "no_sale_in_window": _no_sale_in_window,
    "abc_a": _abc("A", "Es de lo que sostiene la tienda: cuida que no se agote."),
    "abc_b": _abc("B", "Aporta de forma regular: revísalo de vez en cuando."),
    "abc_c": _abc("C", "Aporta poco: antes de volver a comprarlo, piensa si vale la pena tenerlo."),
    "abc_missing_cost": _abc_missing_cost,
    "forecast_range": _forecast_range,
    "forecast_point": _forecast_point,
    "forecast_no_demand": _forecast_no_demand,
}
