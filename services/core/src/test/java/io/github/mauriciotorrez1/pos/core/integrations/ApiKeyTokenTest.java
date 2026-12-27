package io.github.mauriciotorrez1.pos.core.integrations;

import static org.assertj.core.api.Assertions.assertThat;

import io.github.mauriciotorrez1.pos.id.Uuid7;
import java.security.SecureRandom;
import java.time.Duration;
import java.util.UUID;
import org.junit.jupiter.api.Test;

/** The text of an API key and the backoff of the webhooks (ADR 0154). */
class ApiKeyTokenTest {

    @Test
    void aKeyCarriesItsBusinessAVisiblePrefixAndAStableHash() {
        UUID tenant = Uuid7.next();
        String key = ApiKeyToken.generate(tenant, new SecureRandom());

        assertThat(key).startsWith("posk_" + tenant + "_");
        assertThat(ApiKeyToken.tenantOf(key)).contains(tenant);
        assertThat(ApiKeyToken.prefixOf(key)).matches("posk_[A-Za-z0-9_-]{8}").isEqualTo("posk_" + key.substring(42, 50));
        assertThat(ApiKeyToken.hash(key)).hasSize(64).isEqualTo(ApiKeyToken.hash(key)).doesNotContain(key.substring(42));
    }

    @Test
    void textThatIsNotAKeyNamesNoBusiness() {
        assertThat(ApiKeyToken.tenantOf(null)).isEmpty();
        assertThat(ApiKeyToken.tenantOf("posk_not-a-key")).isEmpty();
        assertThat(ApiKeyToken.tenantOf(Uuid7.next() + ".abc")).isEmpty();
    }

    @Test
    void retriesDoubleTheirWaitUpToTheLongest() {
        WebhookProperties properties = new WebhookProperties(8, Duration.ofSeconds(30), Duration.ofMinutes(10), 15, 20,
                null, null, null, false);

        assertThat(properties.backoffAfter(1)).isEqualTo(Duration.ofSeconds(30));
        assertThat(properties.backoffAfter(2)).isEqualTo(Duration.ofMinutes(1));
        assertThat(properties.backoffAfter(3)).isEqualTo(Duration.ofMinutes(2));
        assertThat(properties.backoffAfter(5)).isEqualTo(Duration.ofMinutes(8));
        assertThat(properties.backoffAfter(6)).isEqualTo(Duration.ofMinutes(10));
        assertThat(properties.backoffAfter(40)).isEqualTo(Duration.ofMinutes(10));
    }
}
