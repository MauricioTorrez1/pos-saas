package io.github.mauriciotorrez1.pos.core.storefront;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;

/** The stock state the storefront shows after the safety margin (F3-02, ADR 0155). */
class WebAvailabilityTest {

    @ParameterizedTest(name = "{0} on hand, margin {1}, few at {2} -> {3}")
    @CsvSource({
            // Nothing left after the margin: sold out, even with stock in the store.
            "10000, 10000, 3000, OUT_OF_STOCK",
            "10000, 12000, 3000, OUT_OF_STOCK",
            "0, 0, 3000, OUT_OF_STOCK",
            // The ledger may owe pieces when a register sold more than was received.
            "-2000, 0, 3000, OUT_OF_STOCK",
            // One thousandth left is something: few left.
            "10001, 10000, 3000, LOW_STOCK",
            // At the threshold it is still few; above it, available.
            "13000, 10000, 3000, LOW_STOCK",
            "13001, 10000, 3000, IN_STOCK",
            // Without a margin, the ledger decides alone.
            "5000, 0, 3000, IN_STOCK",
            "500, 0, 3000, LOW_STOCK",
            // A threshold of zero never says few.
            "1, 0, 0, IN_STOCK",
    })
    void theMarginIsKeptBackBeforeDecidingTheState(long onHand, long margin, long lowStock, WebAvailability expected) {
        assertThat(WebAvailability.of(onHand, margin, lowStock)).isEqualTo(expected);
    }

    @Test
    void aNegativeMarginOrThresholdIsRefused() {
        assertThatThrownBy(() -> WebAvailability.of(1000, -1, 0)).isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> WebAvailability.of(1000, 0, -1)).isInstanceOf(IllegalArgumentException.class);
    }

    @Test
    void theApiCodesAreStable() {
        assertThat(WebAvailability.IN_STOCK.code()).isEqualTo("in_stock");
        assertThat(WebAvailability.LOW_STOCK.code()).isEqualTo("low_stock");
        assertThat(WebAvailability.OUT_OF_STOCK.code()).isEqualTo("out_of_stock");
    }
}
