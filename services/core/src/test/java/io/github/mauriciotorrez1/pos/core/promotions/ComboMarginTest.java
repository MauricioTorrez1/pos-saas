package io.github.mauriciotorrez1.pos.core.promotions;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import io.github.mauriciotorrez1.pos.core.promotions.PromotionEvaluator.EvaluatedLine;
import io.github.mauriciotorrez1.pos.core.promotions.PromotionEvaluator.StoredRule;
import io.github.mauriciotorrez1.pos.money.LineTotals;
import io.github.mauriciotorrez1.pos.money.Money;
import io.github.mauriciotorrez1.pos.money.Quantity;
import io.github.mauriciotorrez1.pos.money.TaxRate;
import io.github.mauriciotorrez1.pos.money.Unit;
import io.github.mauriciotorrez1.pos.money.UnitPrice;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ObjectNode;

/** The margin guard of an approved combo (F5-08, ADR 0149): integer cents, the same charge as the register. */
class ComboMarginTest {

    private static final JsonMapper JSON = JsonMapper.builder().build();
    private static final String PIPE = "0194f000-0000-7000-8000-0000000000b1";
    private static final String TAPE = "0194f000-0000-7000-8000-0000000000b2";

    /** A pipe of $116.00 (cost $60 before VAT) and a tape of $23.20 (cost $10), both at 16 %. */
    private static ComboMargin pipeAndTape(Long tapeCostE6) {
        return new ComboMargin(List.of(
                new ComboMargin.Part(PIPE, new UnitPrice(1_160_000), new Quantity(1_000, Unit.PIECE), TaxRate.of(1600), 60_000_000L),
                new ComboMargin.Part(TAPE, new UnitPrice(232_000), new Quantity(1_000, Unit.PIECE), TaxRate.of(1600), tapeCostE6)));
    }

    @Test
    void theRegularPriceIsTheSumOfTheLinesAndTheCostIsBeforeVat() {
        ComboMargin combo = pipeAndTape(10_000_000L);

        assertThat(combo.regularCents()).isEqualTo(13_920);
        assertThat(combo.costCents()).hasValue(7_000);
        assertThat(combo.netCents(13_920)).isEqualTo(12_000);
        // (12000 - 7000) / 12000 = 41.67 %
        assertThat(combo.marginBasisPoints(13_920)).hasValue(4_167);
    }

    @Test
    void theLowestPriceKeepsTheMinimumAndOneCentLessDoesNot() {
        ComboMargin combo = pipeAndTape(10_000_000L);

        long lowest = combo.lowestPriceCents(1_500).orElseThrow();

        // 7000 / 0.85 = 8235.29, up to 8236 before VAT, which is 9554 or so with VAT.
        assertThat(combo.keepsMargin(lowest, 1_500)).isTrue();
        assertThat(combo.keepsMargin(lowest - 1, 1_500)).isFalse();
        assertThat(combo.netCents(lowest)).isGreaterThanOrEqualTo(8_236);
        assertThat(combo.netCents(lowest - 1)).isLessThan(8_236);
    }

    @Test
    void theSuggestionIsAWholePesoBetweenTheLowestAndTheRegularPrice() {
        ComboMargin combo = pipeAndTape(10_000_000L);

        long suggested = combo.suggestedPriceCents(1_500).orElseThrow();

        assertThat(suggested % 100).isZero();
        assertThat(suggested).isBetween(combo.lowestPriceCents(1_500).orElseThrow(), combo.regularCents() - 1);
        assertThat(combo.keepsMargin(suggested, 1_500)).isTrue();
    }

    @Test
    void anUnknownCostIsNeverZero() {
        ComboMargin combo = pipeAndTape(null);

        assertThat(combo.costCents()).isEmpty();
        assertThat(combo.productsWithoutCost()).containsExactly(TAPE);
        assertThat(combo.keepsMargin(13_000, 0)).isFalse();
        assertThat(combo.lowestPriceCents(0)).isEmpty();
        assertThat(combo.marginBasisPoints(13_000)).isEmpty();
    }

    @Test
    void noDiscountKeepsAMarginAboveTheCurrentOne() {
        ComboMargin combo = pipeAndTape(10_000_000L);

        assertThat(combo.lowestPriceCents(5_000)).isEmpty();
        assertThat(combo.suggestedPriceCents(5_000)).isEmpty();
    }

    @Test
    void aPriceOutsideZeroAndTheRegularPriceIsRefused() {
        ComboMargin combo = pipeAndTape(10_000_000L);

        assertThatThrownBy(() -> combo.netCents(-1)).isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> combo.netCents(13_921)).isInstanceOf(IllegalArgumentException.class);
    }

    /** The net the guard measures is exactly what the register charges before VAT, also with mixed rates. */
    @Test
    void theNetMatchesWhatTheEvaluatorChargesAtEveryPrice() {
        List<ComboMargin.Part> parts = List.of(
                new ComboMargin.Part(PIPE, new UnitPrice(1_234_567), new Quantity(1_000, Unit.PIECE), TaxRate.of(1600), 1L),
                new ComboMargin.Part(TAPE, new UnitPrice(98_765), new Quantity(1_000, Unit.METER), TaxRate.EXEMPT, 1L));
        ComboMargin combo = new ComboMargin(parts);
        for (long price = 0; price < combo.regularCents(); price += 37) {
            assertThat(combo.netCents(price)).as("price %d", price).isEqualTo(evaluatorNet(parts, price));
        }
    }

    private static long evaluatorNet(List<ComboMargin.Part> parts, long price) {
        ObjectNode definition = JSON.createObjectNode();
        definition.put("schemaVersion", 2).put("name", "Combo").put("active", true).put("priority", 100).put("stackable", false)
                .putNull("validFrom").putNull("validUntil");
        var ids = definition.putObject("target").put("kind", "products").putArray("productIds");
        ObjectNode action = JSON.createObjectNode().put("type", "bundle_price");
        var items = action.putArray("items");
        List<PromotionLine> lines = new ArrayList<>();
        for (int index = 0; index < parts.size(); index++) {
            ComboMargin.Part part = parts.get(index);
            ids.add(part.productId());
            items.addObject().put("productId", part.productId()).put("quantityMilli", part.quantity().milli());
            lines.add(new PromotionLine("line-" + index, part.productId(), null, null, part.unitPrice(), part.quantity()));
        }
        action.put("bundlePriceCents", price);
        definition.putObject("condition").put("minQuantityMilli", 0);
        definition.set("action", action);
        List<EvaluatedLine> evaluated = PromotionEvaluator.evaluate(List.of(new StoredRule("rule", definition)), lines,
                "2027-01-15T12:00:00-06:00", "America/Mexico_City").lines();
        long net = 0;
        for (int index = 0; index < parts.size(); index++) {
            net += LineTotals.fromTaxIncluded(new Money(evaluated.get(index).amountCents()), parts.get(index).taxRate())
                    .subtotal().cents();
        }
        return net;
    }
}
