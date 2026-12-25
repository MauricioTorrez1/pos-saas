package io.github.mauriciotorrez1.pos.core.promotions;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.fasterxml.jackson.annotation.JsonProperty;
import io.github.mauriciotorrez1.pos.core.promotions.PromotionEvaluator.AppliedRule;
import io.github.mauriciotorrez1.pos.core.promotions.PromotionEvaluator.EvaluatedLine;
import io.github.mauriciotorrez1.pos.core.promotions.PromotionEvaluator.Evaluation;
import io.github.mauriciotorrez1.pos.core.promotions.PromotionEvaluator.StoredRule;
import io.github.mauriciotorrez1.pos.money.MoneyException;
import io.github.mauriciotorrez1.pos.money.Quantity;
import io.github.mauriciotorrez1.pos.money.Unit;
import io.github.mauriciotorrez1.pos.money.UnitPrice;
import java.io.IOException;
import java.io.InputStream;
import java.io.UncheckedIOException;
import java.util.List;
import java.util.Objects;
import java.util.stream.Stream;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.MethodSource;
import tools.jackson.databind.DeserializationFeature;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.MapperFeature;
import tools.jackson.databind.PropertyNamingStrategies;
import tools.jackson.databind.json.JsonMapper;

/** Runs the promotion cases of packages/contracts, the same ones the register runs in Vitest (F3-12, F3-13, ADR 0141, ADR 0143). */
class PromotionEvaluationContractTest {

    // Strict on purpose: a case with decimals or a misspelled field must fail, not be adjusted.
    private static final JsonMapper STRICT_MAPPER = JsonMapper.builder()
            .propertyNamingStrategy(PropertyNamingStrategies.SNAKE_CASE)
            .disable(MapperFeature.ALLOW_COERCION_OF_SCALARS)
            .disable(DeserializationFeature.ACCEPT_FLOAT_AS_INT)
            .enable(DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES)
            .enable(DeserializationFeature.FAIL_ON_MISSING_CREATOR_PROPERTIES)
            .build();

    private static final CaseFile CASES = read("/contracts/cases/promotion-evaluation.json");

    static Stream<EvaluationCase> evaluations() {
        return CASES.evaluations().stream();
    }

    static Stream<EvaluationRejection> evaluationRejections() {
        return CASES.evaluationRejections().stream();
    }

    static Stream<RuleRejection> ruleRejections() {
        return CASES.ruleRejections().stream();
    }

    @ParameterizedTest(name = "{0}")
    @MethodSource("evaluations")
    void evaluatesLikeTheRegister(EvaluationCase evaluation) {
        Evaluation result = PromotionEvaluator.evaluate(rulesOf(evaluation.rules()), linesOf(evaluation.lines()),
                evaluation.at(), evaluation.timeZone());

        assertThat(result.lines()).containsExactlyElementsOf(evaluation.expectedLines().stream()
                .map(line -> new EvaluatedLine(line.lineId(), line.ruleId(),
                        line.applied().stream().map(rule -> new AppliedRule(rule.ruleId(), rule.discountCents())).toList(),
                        line.baseAmountCents(), line.discountCents(), line.amountCents()))
                .toList());
        assertThat(result.totalDiscountCents()).isEqualTo(evaluation.expectedTotalDiscountCents());
        assertThat(result.skippedRuleIds()).containsExactlyElementsOf(evaluation.expectedSkippedRuleIds());
    }

    @ParameterizedTest(name = "{0}")
    @MethodSource("evaluationRejections")
    void refusesWhatTheRegisterRefuses(EvaluationRejection rejection) {
        assertThatThrownBy(() -> PromotionEvaluator.evaluate(rulesOf(rejection.rules()), linesOf(rejection.lines()),
                rejection.at(), rejection.timeZone()))
                .satisfies(error -> assertThat(codeOf(error)).isEqualTo(rejection.expectedError()));
    }

    @ParameterizedTest(name = "{0}")
    @MethodSource("ruleRejections")
    void rejectsTheDefinitionWithTheSameCode(RuleRejection rejection) {
        assertThatThrownBy(() -> PromotionRuleParser.parse(rejection.definition()))
                .isInstanceOfSatisfying(PromotionException.class,
                        error -> assertThat(error.code().wireName()).isEqualTo(rejection.expectedError()));
    }

    @Test
    void writesEveryAppliedRuleBackAsTheSameJson() {
        for (EvaluationCase evaluation : CASES.evaluations()) {
            List<String> skipped = evaluation.expectedSkippedRuleIds();
            for (RuleCase rule : evaluation.rules()) {
                if (!skipped.contains(rule.id())) {
                    // Read back as text, so a long and an int of the same value are the same number.
                    JsonNode written = STRICT_MAPPER.readTree(PromotionRuleParser.parse(rule.definition()).toJson().toString());
                    assertThat(written).as(rule.id()).isEqualTo(rule.definition());
                }
            }
        }
    }

    // --- helpers ----------------------------------------------------------------------------------------------

    private static List<StoredRule> rulesOf(List<RuleCase> rules) {
        return rules.stream().map(rule -> new StoredRule(rule.id(), rule.definition())).toList();
    }

    private static List<PromotionLine> linesOf(List<LineCase> lines) {
        return lines.stream()
                .map(line -> new PromotionLine(line.lineId(), line.productId(), line.categoryCode(), line.brand(),
                        new UnitPrice(line.unitPriceE4()), new Quantity(line.quantityMilli(), Unit.fromCode(line.unit()))))
                .toList();
    }

    private static String codeOf(Throwable error) {
        if (error instanceof PromotionException promotion) {
            return promotion.code().wireName();
        }
        if (error instanceof MoneyException money) {
            return money.code().wireName();
        }
        throw new AssertionError("Unexpected error", error);
    }

    private static CaseFile read(String resource) {
        try (InputStream cases = PromotionEvaluationContractTest.class.getResourceAsStream(resource)) {
            return STRICT_MAPPER.readValue(Objects.requireNonNull(cases, resource + " not found"), CaseFile.class);
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }

    private record CaseFile(@JsonProperty("$schema") String schema, List<EvaluationCase> evaluations,
            List<EvaluationRejection> evaluationRejections, List<RuleRejection> ruleRejections) {
    }

    private record RuleCase(String id, JsonNode definition) {
    }

    private record LineCase(String lineId, String productId, String categoryCode, String brand, long unitPriceE4,
            long quantityMilli, String unit) {
    }

    private record ExpectedApplied(String ruleId, long discountCents) {
    }

    private record ExpectedLine(String lineId, String ruleId, List<ExpectedApplied> applied, long baseAmountCents,
            long discountCents, long amountCents) {
    }

    private record EvaluationCase(String name, String at, String timeZone, List<RuleCase> rules, List<LineCase> lines,
            List<ExpectedLine> expectedLines, long expectedTotalDiscountCents, List<String> expectedSkippedRuleIds) {

        @Override
        public String toString() {
            return name;
        }
    }

    private record EvaluationRejection(String name, String at, String timeZone, List<RuleCase> rules,
            List<LineCase> lines, String expectedError) {

        @Override
        public String toString() {
            return name;
        }
    }

    private record RuleRejection(String name, JsonNode definition, String expectedError) {

        @Override
        public String toString() {
            return name;
        }
    }
}
