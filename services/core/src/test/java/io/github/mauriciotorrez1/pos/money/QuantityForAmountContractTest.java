package io.github.mauriciotorrez1.pos.money;

import static org.assertj.core.api.Assertions.assertThat;

import com.fasterxml.jackson.annotation.JsonProperty;
import java.util.List;
import java.util.stream.Stream;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.MethodSource;

/** Runs the quantity for amount cases of packages/contracts (E1-64). */
class QuantityForAmountContractTest {

    private static final CaseFile CASES = ContractCases.read("quantity-for-amount.json", CaseFile.class);

    static Stream<ConversionCase> conversions() {
        return CASES.conversions().stream();
    }

    static Stream<RejectionCase> rejections() {
        return CASES.rejections().stream();
    }

    @ParameterizedTest(name = "{0}")
    @MethodSource("conversions")
    void sellsTheLargestQuantityTheAmountPaysFor(ConversionCase conversionCase) {
        UnitPrice unitPrice = new UnitPrice(conversionCase.unitPriceE4());

        Quantity quantity = QuantityForAmount.of(
                new Money(conversionCase.amountCents()), unitPrice, Unit.fromCode(conversionCase.unit()));

        assertThat(quantity.milli()).isEqualTo(conversionCase.expectedQuantityMilli());
        assertThat(quantity.unit().code()).isEqualTo(conversionCase.unit());
        assertThat(LineAmount.of(unitPrice, quantity).cents()).isEqualTo(conversionCase.expectedLineAmountCents());
    }

    @ParameterizedTest(name = "{0}")
    @MethodSource("rejections")
    void rejectsInvalidInput(RejectionCase rejectionCase) {
        ContractCases.assertFailsWith(
                () -> QuantityForAmount.of(
                        new Money(rejectionCase.amountCents()),
                        new UnitPrice(rejectionCase.unitPriceE4()),
                        Unit.fromCode(rejectionCase.unit())),
                rejectionCase.expectedError());
    }

    private record CaseFile(
            @JsonProperty("$schema") String schema, List<ConversionCase> conversions, List<RejectionCase> rejections) {}

    private record ConversionCase(
            String name,
            long amountCents,
            long unitPriceE4,
            String unit,
            long expectedQuantityMilli,
            long expectedLineAmountCents) {

        @Override
        public String toString() {
            return name;
        }
    }

    private record RejectionCase(
            String name, long amountCents, long unitPriceE4, String unit, String expectedError) {

        @Override
        public String toString() {
            return name;
        }
    }
}
