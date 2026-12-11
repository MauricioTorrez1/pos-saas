package io.github.mauriciotorrez1.pos.money;

import static org.assertj.core.api.Assertions.assertThat;

import com.fasterxml.jackson.annotation.JsonProperty;
import java.util.List;
import java.util.stream.Stream;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.MethodSource;

/** Runs the package price cases of packages/contracts (E1-71). */
class PackagePriceContractTest {

    private static final CaseFile CASES = ContractCases.read("package-price.json", CaseFile.class);

    static Stream<PriceCase> prices() {
        return CASES.prices().stream();
    }

    static Stream<RejectionCase> rejections() {
        return CASES.rejections().stream();
    }

    @ParameterizedTest(name = "{0}")
    @MethodSource("prices")
    void pricesEachUnitOfThePackage(PriceCase priceCase) {
        Quantity units = new Quantity(priceCase.unitsMilli(), Unit.fromCode(priceCase.unit()));

        UnitPrice unitPrice = PackagePrice.unitPrice(new Money(priceCase.packagePriceCents()), units);

        assertThat(unitPrice.e4()).isEqualTo(priceCase.expectedUnitPriceE4());
        assertThat(LineAmount.of(unitPrice, units).cents()).isEqualTo(priceCase.expectedPackageAmountCents());
    }

    @ParameterizedTest(name = "{0}")
    @MethodSource("rejections")
    void rejectsInvalidInput(RejectionCase rejectionCase) {
        ContractCases.assertFailsWith(
                () -> PackagePrice.unitPrice(
                        new Money(rejectionCase.packagePriceCents()),
                        new Quantity(rejectionCase.unitsMilli(), Unit.fromCode(rejectionCase.unit()))),
                rejectionCase.expectedError());
    }

    private record CaseFile(
            @JsonProperty("$schema") String schema, List<PriceCase> prices, List<RejectionCase> rejections) {}

    private record PriceCase(
            String name,
            long packagePriceCents,
            long unitsMilli,
            String unit,
            long expectedUnitPriceE4,
            long expectedPackageAmountCents) {

        @Override
        public String toString() {
            return name;
        }
    }

    private record RejectionCase(
            String name, long packagePriceCents, long unitsMilli, String unit, String expectedError) {

        @Override
        public String toString() {
            return name;
        }
    }
}
