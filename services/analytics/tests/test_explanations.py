"""Tests of the explanations of suggestions (F5-07, ADR 0119). The Claude client is always a fake: no test calls the API."""

import json
from collections.abc import Iterator
from datetime import date
from decimal import Decimal
from pathlib import Path
from types import SimpleNamespace
from typing import Any, get_args

import anthropic
import httpx2
import pytest
from fastapi.testclient import TestClient

from pos_analytics.assortment.api import REGISTER_DB_VARIABLE, get_explainer
from pos_analytics.assortment.cli import main as cli_main
from pos_analytics.explanations.budget import DailyBudget, DailyLimits, FileUsageStore, MemoryUsageStore
from pos_analytics.explanations.builders import abc_suggestion, forecast_suggestion, slow_mover_suggestion
from pos_analytics.explanations.cache import FileExplanationCache, MemoryExplanationCache
from pos_analytics.explanations.explainer import (
    CACHE_DIR_VARIABLE,
    DEFAULT_MODEL,
    SYSTEM_PROMPT,
    Explainer,
    build_explainer,
    request_payload,
)
from pos_analytics.explanations.figures import allowed_figures, figures_in, parse_figure, unsupported_figures
from pos_analytics.explanations.names import RegisterProductNames
from pos_analytics.explanations.suggestion import ReasonCode, Suggestion, money, quantity, unit_cost
from pos_analytics.explanations.templates import render_template
from pos_analytics.forecast.api import ARTIFACTS_VARIABLE, get_forecast_explainer
from pos_analytics.forecast.sources import FrameSalesSource
from pos_analytics.forecast.training import train_tenant
from pos_analytics.main import app
from pos_analytics.owner_auth import CallerCheck, get_identity_verifier
from test_assortment import register_database
from test_forecast import NOW, demand, end_of

SLOW_ROW: dict[str, Any] = {
    "product_id": "p1",
    "unit": "piece",
    "reason_code": "no_sale_in_window",
    "window_days": 90,
    "stock_milli": 6000,
    "unit_cost_e6": 725_000_000,
    "tied_up_cents": 435_000,
    "last_sale_day": "2026-09-01",
    "days_since_last_sale": 95,
    "first_seen_day": "2026-01-10",
    "days_known": 300,
    "flags": [],
}
GOOD_TEXT = (
    "Pintura vinílica 19 L no se vende desde el 1 de septiembre de 2026 (95 días) y tiene 6 piezas. "
    "Ahí hay $4,350.00 parados; considera una promoción."
)
GOOD_POST = "¿Vas a pintar? Tenemos Pintura vinílica 19 L en la tienda. ¡Pásate!"


def slow_suggestion(tenant_id: str = "tenant-a") -> Suggestion:
    return slow_mover_suggestion(tenant_id, SLOW_ROW, "Pintura vinílica 19 L")


class FakeMessages:
    """Answers every request with the same JSON and records what was sent."""

    def __init__(self, answer: dict[str, Any] | str, stop_reason: str = "end_turn", error: Exception | None = None) -> None:
        self.answer = answer if isinstance(answer, str) else json.dumps(answer, ensure_ascii=False)
        self.stop_reason = stop_reason
        self.error = error
        self.calls: list[dict[str, Any]] = []

    def create(self, **kwargs: Any) -> SimpleNamespace:
        self.calls.append(kwargs)
        if self.error is not None:
            raise self.error
        usage = SimpleNamespace(input_tokens=200, output_tokens=120, cache_creation_input_tokens=0, cache_read_input_tokens=900)
        return SimpleNamespace(
            stop_reason=self.stop_reason, model=kwargs["model"], usage=usage,
            content=[SimpleNamespace(type="text", text=self.answer)],
        )


def explainer_with(
    messages: FakeMessages | None, limits: DailyLimits | None = None, today: date = date(2026, 12, 21)
) -> tuple[Explainer, DailyBudget]:
    budget = DailyBudget(limits or DailyLimits(), MemoryUsageStore(), lambda: today)
    client = SimpleNamespace(messages=messages) if messages is not None else None
    return Explainer(client, MemoryExplanationCache(), budget), budget  # type: ignore[arg-type]


# The request


def test_the_model_phrases_the_facts_and_the_answer_is_kept() -> None:
    messages = FakeMessages({"explanation": GOOD_TEXT, "post": GOOD_POST})
    explainer, budget = explainer_with(messages)

    explanation = explainer.explain(slow_suggestion())

    assert (explanation.source, explanation.model, explanation.text, explanation.post) == ("model", DEFAULT_MODEL, GOOD_TEXT, GOOD_POST)
    assert explanation.facts["tied_up"] == "$4,350.00"
    [call] = messages.calls
    assert call["model"] == "claude-haiku-5-5"
    assert call["system"] == [{"type": "text", "text": SYSTEM_PROMPT, "cache_control": {"type": "ephemeral"}}]
    assert call["output_config"]["format"]["type"] == "json_schema"
    assert budget.usage("tenant-a").requests == 1 and budget.usage("tenant-a").tokens == 1220


def test_only_the_name_the_reason_and_the_figures_travel() -> None:
    payload = json.loads(request_payload(slow_suggestion("tenant-secret")))

    assert set(payload) == {"kind", "reason_code", "product_name", "facts", "wants_post"}
    assert "tenant-secret" not in json.dumps(payload)
    assert payload["product_name"] == "Pintura vinílica 19 L"


def test_the_static_instructions_are_long_enough_to_be_cached() -> None:
    assert len(SYSTEM_PROMPT) > 2500  # about 1,000 tokens; Haiku 5.5 caches from 512


# Figures


def test_an_invented_figure_drops_the_answer_for_the_template() -> None:
    wrong = GOOD_TEXT.replace("$4,350.00", "$4,500.00")
    explainer, _ = explainer_with(FakeMessages({"explanation": wrong, "post": GOOD_POST}))

    explanation = explainer.explain(slow_suggestion())

    assert (explanation.source, explanation.fallback_reason) == ("template", "invalid_figures")
    assert "$4,350.00" in explanation.text


@pytest.mark.parametrize(
    ("text", "post"),
    [
        ("Pintura vinílica 19 L lleva noventa y cinco días sin venderse.", GOOD_POST),
        (GOOD_TEXT, "¡Pintura vinílica 19 L con 20 % de descuento!"),
        (GOOD_TEXT, ""),
    ],
)
def test_figures_in_words_a_discount_of_its_own_or_a_missing_post_are_refused(text: str, post: str) -> None:
    explainer, _ = explainer_with(FakeMessages({"explanation": text, "post": post}))

    assert explainer.explain(slow_suggestion()).source == "template"


def test_the_validator_accepts_the_same_value_written_another_way_and_rejects_any_other() -> None:
    allowed = allowed_figures(slow_suggestion())

    assert unsupported_figures("Hay 4350 pesos, o $4,350.0, en 6.000 piezas de 19 L", allowed) == []
    assert unsupported_figures("Hay $4,351.00 parados", allowed) == ["4,351.00"]
    assert unsupported_figures("Lleva diez días", allowed) == ["diez"]
    assert (parse_figure("1,234"), parse_figure("2,5"), parse_figure("1.234.567")) == (1234, 2.5, 1234567)
    assert figures_in("Broca 1/4 de 6.35 mm") == [1, 4, Decimal("6.35")]


# Fallbacks


def test_without_an_api_key_no_client_is_created_and_templates_are_used(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    def refuse(*_args: Any, **_kwargs: Any) -> None:
        raise AssertionError("no client may be created without ANTHROPIC_API_KEY")

    monkeypatch.setattr(anthropic, "Anthropic", refuse)
    explainer = build_explainer({CACHE_DIR_VARIABLE: str(tmp_path), "ANTHROPIC_API_KEY": "  "})

    explanation = explainer.explain(slow_suggestion())

    assert (explanation.source, explanation.fallback_reason) == ("template", "no_api_key")
    assert explanation.post is not None and "Pintura vinílica 19 L" in explanation.post


@pytest.mark.parametrize(
    ("messages", "reason"),
    [
        (FakeMessages({"explanation": GOOD_TEXT, "post": GOOD_POST}, stop_reason="refusal"), "model_refused"),
        (FakeMessages({"explanation": GOOD_TEXT, "post": GOOD_POST}, stop_reason="max_tokens"), "answer_cut"),
        (FakeMessages("not json"), "malformed_answer"),
        (FakeMessages("", error=anthropic.APIConnectionError(request=httpx2.Request("POST", "https://x"))), "api_unreachable"),
    ],
)
def test_any_failure_of_the_model_falls_back_to_the_template(messages: FakeMessages, reason: str) -> None:
    explainer, _ = explainer_with(messages)

    explanation = explainer.explain(slow_suggestion())

    assert (explanation.source, explanation.fallback_reason) == ("template", reason)


# Cache


def test_the_second_run_reads_the_cache_and_pays_nothing(tmp_path: Path) -> None:
    messages = FakeMessages({"explanation": GOOD_TEXT, "post": GOOD_POST})

    def fresh_explainer() -> Explainer:
        budget = DailyBudget(DailyLimits(), FileUsageStore(tmp_path), lambda: date(2026, 12, 21))
        return Explainer(SimpleNamespace(messages=messages), FileExplanationCache(tmp_path), budget)  # type: ignore[arg-type]

    first = fresh_explainer().explain(slow_suggestion())
    second = fresh_explainer().explain(slow_suggestion())

    assert len(messages.calls) == 1
    assert (first.cached, second.cached, second.source, second.text) == (False, True, "model", GOOD_TEXT)


def test_new_figures_miss_the_cache() -> None:
    messages = FakeMessages({"explanation": GOOD_TEXT, "post": GOOD_POST})
    explainer, _ = explainer_with(messages)
    explainer.explain(slow_suggestion())

    changed = slow_mover_suggestion("tenant-a", {**SLOW_ROW, "stock_milli": 7000}, "Pintura vinílica 19 L")
    explainer.explain(changed)

    assert len(messages.calls) == 2


# Daily limits


def test_each_business_has_its_own_daily_limit_of_requests() -> None:
    messages = FakeMessages({"explanation": GOOD_TEXT, "post": GOOD_POST})
    explainer, _ = explainer_with(messages, DailyLimits(max_requests=1))
    explainer.explain(slow_suggestion("tenant-a"))

    other_product = slow_mover_suggestion("tenant-a", {**SLOW_ROW, "stock_milli": 7000}, "Pintura vinílica 19 L")
    limited = explainer.explain(other_product)
    other_business = explainer.explain(slow_suggestion("tenant-b"))

    assert (limited.source, limited.fallback_reason) == ("template", "daily_limit")
    assert other_business.source == "model"
    assert len(messages.calls) == 2


def test_the_token_limit_stops_requests_until_the_next_day() -> None:
    today = [date(2026, 12, 21)]
    budget = DailyBudget(DailyLimits(max_requests=10, max_tokens=1000), MemoryUsageStore(), lambda: today[0])

    assert budget.try_reserve("tenant-a")
    budget.record_tokens("tenant-a", 1220)
    assert not budget.try_reserve("tenant-a")
    today[0] = date(2026, 12, 22)
    assert budget.try_reserve("tenant-a")


def test_a_zero_limit_turns_the_model_off() -> None:
    messages = FakeMessages({"explanation": GOOD_TEXT, "post": GOOD_POST})
    explainer, _ = explainer_with(messages, DailyLimits(max_requests=0))

    assert explainer.explain(slow_suggestion()).fallback_reason == "daily_limit"
    assert messages.calls == []


def test_a_limit_that_is_not_a_whole_number_is_refused(tmp_path: Path) -> None:
    with pytest.raises(ValueError, match="EXPLANATIONS_MAX_REQUESTS_PER_DAY"):
        build_explainer({CACHE_DIR_VARIABLE: str(tmp_path), "EXPLANATIONS_MAX_REQUESTS_PER_DAY": "-1"})


# Templates


def every_reason_suggestion() -> list[Suggestion]:
    summary = {"window": {"days": 90}, "metric": "gross_profit"}
    abc_row = {
        "product_id": "p2", "unit": "kilogram", "abc_class": "A", "xyz_class": "X", "metric_share_pct": 12.3456,
        "revenue_cents": 1_234_550, "gross_profit_cents": 400_000, "sold_milli": 2500, "stock_milli": 10_000,
        "turnover": 1.23456, "days_of_inventory": 45.6,
    }
    week = {"week_start": "2027-01-04", "quantity_milli": 40_000, "low_milli": 30_000, "high_milli": 52_000}
    return [
        slow_mover_suggestion("t", {**SLOW_ROW, "reason_code": "never_sold", "last_sale_day": None}, "Pintura"),
        slow_mover_suggestion("t", {**SLOW_ROW, "unit_cost_e6": None, "tied_up_cents": None}, "Pintura"),
        *(abc_suggestion("t", {**abc_row, "abc_class": label}, summary, "Cemento 50 kg") for label in ("A", "B", "C")),
        abc_suggestion("t", {**abc_row, "abc_class": None, "gross_profit_cents": None}, summary, "Cemento 50 kg"),
        forecast_suggestion("t", {"unit": "piece", "weeks": [week]}, "Taquete 5/16"),
        forecast_suggestion("t", {"unit": "piece", "weeks": [{**week, "low_milli": None, "high_milli": None}]}, None),
        forecast_suggestion("t", {"unit": "piece", "weeks": [{**week, "quantity_milli": 0}]}, "Taquete 5/16"),
    ]


def test_there_is_a_spanish_template_for_every_reason_code_and_it_passes_the_figure_check() -> None:
    suggestions = every_reason_suggestion()

    assert {suggestion.reason_code for suggestion in suggestions} == set(get_args(ReasonCode.__value__))
    for suggestion in suggestions:
        text, post = render_template(suggestion)
        assert text.startswith(("Pintura", "Cemento", "Para la semana", "Este producto")), text
        assert unsupported_figures(text, allowed_figures(suggestion)) == [], text
        assert (post is not None) == (suggestion.kind == "slow_mover")


def test_the_templates_read_well() -> None:
    by_reason = {suggestion.reason_code: render_template(suggestion)[0] for suggestion in every_reason_suggestion()}

    assert by_reason["abc_a"] == (
        "Cemento 50 kg es clase A: aportó el 12.35 % de la utilidad bruta de los últimos 90 días, con $12,345.50 de "
        "venta. Es de lo que sostiene la tienda: cuida que no se agote."
    )
    assert "No tiene costo capturado" in by_reason["no_sale_in_window"]
    assert "entre 30 piezas y 52 piezas" in by_reason["forecast_range"]
    assert by_reason["forecast_point"].endswith("de Este producto. Todavía no hay historia suficiente para dar un rango.")


def test_figures_are_written_the_mexican_way() -> None:
    assert (money(123_456_789), money(-1200), unit_cost(725_005_000)) == ("$1,234,567.89", "-$12.00", "$725.01")
    assert (quantity(1000, "piece"), quantity(2500, "kilogram"), quantity(150_000, "meter")) == ("1 pieza", "2.5 kg", "150 m")


# Command line and endpoints


def test_the_command_line_explains_slow_movers_with_their_names(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)
    monkeypatch.setenv(CACHE_DIR_VARIABLE, str(tmp_path / "cache"))
    path = str(register_database(tmp_path / "pos.db"))

    code = cli_main(["slow-movers", "--tenant", "a", "--source", path, "--as-of", "2026-05-15", "--windows", "60", "--explain"])

    rows = json.loads(capsys.readouterr().out)["products"]
    assert code == 0
    assert rows[0]["explanation"]["source"] == "template"
    assert rows[0]["explanation"]["text"].startswith("Cable tiene 150 m en existencia")
    assert "Cable" in rows[0]["explanation"]["post"]


def test_names_are_read_only_for_the_business_asked(tmp_path: Path) -> None:
    names = RegisterProductNames(register_database(tmp_path / "pos.db"))

    assert names.names("a", ["typed", "other"]) == {"typed": "Taladro"}


class FakeVerifier:
    def __init__(self, tenant_id: str) -> None:
        self.tenant_id = tenant_id

    def check(self, access_token: str) -> CallerCheck:
        return CallerCheck("owner", self.tenant_id)


@pytest.fixture
def owner_a() -> Iterator[FakeMessages]:
    messages = FakeMessages({"explanation": "Taladro es de lo que más se vende.", "post": ""})
    explainer, _ = explainer_with(messages)
    app.dependency_overrides[get_identity_verifier] = lambda: FakeVerifier("a")
    app.dependency_overrides[get_explainer] = lambda: explainer
    app.dependency_overrides[get_forecast_explainer] = lambda: explainer
    yield messages
    app.dependency_overrides.clear()


def get(path: str) -> dict[str, Any]:
    response = TestClient(app).get(path, headers={"Authorization": "Bearer token"})
    assert response.status_code == 200, response.text
    return response.json()


def test_the_endpoints_explain_only_when_asked(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, owner_a: FakeMessages) -> None:
    monkeypatch.setenv(REGISTER_DB_VARIABLE, str(register_database(tmp_path / "pos.db")))

    plain = get("/abc-classification?as_of=2026-03-10&metric=revenue")
    explained = get("/abc-classification?as_of=2026-03-10&metric=revenue&explain=true&explain_limit=1")

    assert all("explanation" not in row for row in plain["products"])
    first, *rest = explained["products"]
    assert first["product_id"] == "typed" and first["explanation"]["source"] == "model"
    assert all("explanation" not in row for row in rest)
    assert json.loads(owner_a.calls[0]["messages"][0]["content"])["product_name"] == "Taladro"


def test_the_forecast_endpoint_explains_the_first_week(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, owner_a: FakeMessages) -> None:
    source = FrameSalesSource(demand("a", {"drill": [2.5] * 14}))
    train_tenant("a", source, tmp_path, as_of=end_of(14), now=NOW)
    monkeypatch.setenv(ARTIFACTS_VARIABLE, str(tmp_path))
    monkeypatch.delenv(REGISTER_DB_VARIABLE, raising=False)
    owner_a.answer = "not json"

    [product] = get("/demand-forecast?explain=true")["products"]

    assert product["explanation"]["source"] == "template"
    assert product["explanation"]["text"].startswith("Para la semana del")
    assert "Este producto" in product["explanation"]["text"]
