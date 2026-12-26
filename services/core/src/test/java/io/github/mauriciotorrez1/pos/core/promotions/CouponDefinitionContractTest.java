package io.github.mauriciotorrez1.pos.core.promotions;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.fasterxml.jackson.annotation.JsonProperty;
import java.io.IOException;
import java.io.InputStream;
import java.io.UncheckedIOException;
import java.util.List;
import java.util.Objects;
import java.util.UUID;
import java.util.stream.Stream;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.MethodSource;
import tools.jackson.databind.DeserializationFeature;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.PropertyNamingStrategies;
import tools.jackson.databind.json.JsonMapper;

/** Runs the coupon cases of packages/contracts, the same ones the register and the panel run in Vitest (F3-15, ADR 0153). */
class CouponDefinitionContractTest {

    private static final JsonMapper STRICT_MAPPER = JsonMapper.builder()
            .propertyNamingStrategy(PropertyNamingStrategies.SNAKE_CASE)
            .enable(DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES)
            .enable(DeserializationFeature.FAIL_ON_MISSING_CREATOR_PROPERTIES)
            .build();

    private static final CaseFile CASES = read("/contracts/cases/coupon-definition.json");

    static Stream<CouponCase> coupons() {
        return CASES.coupons().stream();
    }

    static Stream<Rejection> rejections() {
        return CASES.rejections().stream();
    }

    @ParameterizedTest(name = "{0}")
    @MethodSource("coupons")
    void readsTheCouponAndItsRuleLikeTheRegister(CouponCase entry) {
        CouponDefinition coupon = CouponParser.parse(entry.definition());

        JsonNode rule = coupon.promotionRule(UUID.fromString(entry.couponId()));
        if (entry.expectedRule() == null || entry.expectedRule().isNull()) {
            assertThat(rule).isNull();
        } else {
            assertThat(STRICT_MAPPER.readTree(rule.toString())).isEqualTo(entry.expectedRule());
            // The rule of a coupon is a rule like any other: the evaluator reads it.
            assertThat(PromotionRuleParser.parse(rule).stackable()).isTrue();
        }
        assertThat(coupon.isOfflineEligible()).isEqualTo(entry.expectedOfflineEligible());
        assertThat(STRICT_MAPPER.readTree(coupon.toJson().toString())).isEqualTo(entry.definition());
    }

    @ParameterizedTest(name = "{0}")
    @MethodSource("rejections")
    void rejectsTheDefinitionWithTheSameCode(Rejection rejection) {
        assertThatThrownBy(() -> CouponParser.parse(rejection.definition()))
                .isInstanceOfSatisfying(CouponException.class,
                        error -> assertThat(error.code().wireName()).isEqualTo(rejection.expectedError()));
    }

    @ParameterizedTest(name = "\"{0}\" is looked up as {1}")
    @CsvSource(delimiter = '|', ignoreLeadingAndTrailingWhitespace = false, value = {"verano10|VERANO10", "  Regalo-7f3k\t|REGALO-7F3K", "VERANO10|VERANO10", "café|CAFé"})
    void normalizesATypedCodeLikeTheRegister(String typed, String expected) {
        assertThat(CouponParser.normalize(typed)).isEqualTo(expected);
    }

    @Test
    void givesASingleUseCouponATotalLimitOfOne() {
        CouponDefinition single = CouponParser.parse(CASES.coupons().stream()
                .filter(entry -> entry.definition().get("usage").asString().equals("single_use")).findFirst().orElseThrow()
                .definition());

        assertThat(single.totalLimit()).isEqualTo(1);
    }

    private static CaseFile read(String resource) {
        try (InputStream cases = CouponDefinitionContractTest.class.getResourceAsStream(resource)) {
            return STRICT_MAPPER.readValue(Objects.requireNonNull(cases, resource + " not found"), CaseFile.class);
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }

    private record CaseFile(@JsonProperty("$schema") String schema, List<CouponCase> coupons, List<Rejection> rejections) {
    }

    private record CouponCase(String name, String couponId, JsonNode definition, JsonNode expectedRule,
            boolean expectedOfflineEligible) {

        @Override
        public String toString() {
            return name;
        }
    }

    private record Rejection(String name, JsonNode definition, String expectedError) {

        @Override
        public String toString() {
            return name;
        }
    }
}
