package io.github.mauriciotorrez1.pos.core.invoicing;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;

/** Which channel may invoice a sale already in a stamped global under each policy (ADR 0093). */
class SaleInGlobalPolicyTest {

    @ParameterizedTest(name = "{0}: panel {1}, portal {2}")
    @CsvSource({
            "refuse, false, false",
            "store_only, true, false",
            "allow, true, true"})
    void eachPolicyLetsTheRightChannelsInvoice(String wireName, boolean panel, boolean portal) {
        SaleInGlobalPolicy policy = SaleInGlobalPolicy.fromWireName(wireName).orElseThrow();

        assertThat(policy.allows(InvoiceChannel.PANEL)).isEqualTo(panel);
        assertThat(policy.allows(InvoiceChannel.PORTAL)).isEqualTo(portal);
        assertThat(policy.wireName()).isEqualTo(wireName);
    }

    @Test
    void theDefaultIsTheStoreAndAnUnknownNameIsNoPolicy() {
        assertThat(SaleInGlobalPolicy.DEFAULT).isEqualTo(SaleInGlobalPolicy.STORE_ONLY);
        assertThat(SaleInGlobalPolicy.fromWireName("sometimes")).isEmpty();
        assertThat(SaleInGlobalPolicy.fromWireName(null)).isEmpty();
    }
}
