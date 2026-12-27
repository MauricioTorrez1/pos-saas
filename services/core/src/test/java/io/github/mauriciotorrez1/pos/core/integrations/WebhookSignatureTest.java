package io.github.mauriciotorrez1.pos.core.integrations;

import static org.assertj.core.api.Assertions.assertThat;

import java.security.SecureRandom;
import java.time.Duration;
import java.time.Instant;
import org.junit.jupiter.api.Test;

/** The signature a receiver checks (ADR 0154): HMAC-SHA256 over the timestamp and the body, with a replay window. */
class WebhookSignatureTest {

    private static final String SECRET = "whsec_test-secret";
    private static final String BODY = "{\"id\":\"e1\",\"type\":\"sale.completed\",\"data\":{\"totalCents\":11600}}";
    private static final Instant NOW = Instant.parse("2026-12-26T18:00:00Z");

    @Test
    void theSignatureIsTheKnownHmacOfTheTimestampAndTheBody() {
        // Computed with: printf '1700000000.{}' | openssl dgst -sha256 -hmac secret
        assertThat(WebhookSignature.sign("secret", 1_700_000_000L, "{}"))
                .isEqualTo("v1=b8569b78799ff9e3cbff0fc2d63a33a2b57f3282abd07c37ae5e8e7d79a5f163");
    }

    @Test
    void aReceiverAcceptsAnAuthenticRecentDelivery() {
        long timestamp = NOW.getEpochSecond() - 30;
        String signature = WebhookSignature.sign(SECRET, timestamp, BODY);

        assertThat(WebhookSignature.verify(SECRET, Long.toString(timestamp), BODY, signature, NOW, WebhookSignature.DEFAULT_TOLERANCE)).isTrue();
    }

    @Test
    void aChangedBodyAnotherSecretOrAnotherTimestampIsRejected() {
        long timestamp = NOW.getEpochSecond();
        String signature = WebhookSignature.sign(SECRET, timestamp, BODY);
        Duration tolerance = WebhookSignature.DEFAULT_TOLERANCE;

        assertThat(WebhookSignature.verify(SECRET, Long.toString(timestamp), BODY.replace("11600", "1"), signature, NOW, tolerance)).isFalse();
        assertThat(WebhookSignature.verify("whsec_other", Long.toString(timestamp), BODY, signature, NOW, tolerance)).isFalse();
        assertThat(WebhookSignature.verify(SECRET, Long.toString(timestamp + 1), BODY, signature, NOW, tolerance)).isFalse();
        assertThat(WebhookSignature.verify(SECRET, "not-a-number", BODY, signature, NOW, tolerance)).isFalse();
        assertThat(WebhookSignature.verify(SECRET, null, BODY, signature, NOW, tolerance)).isFalse();
    }

    @Test
    void aCapturedDeliverySentAgainLaterIsAReplayAndIsRejected() {
        long capturedAt = NOW.getEpochSecond();
        String signature = WebhookSignature.sign(SECRET, capturedAt, BODY);

        Instant tenMinutesLater = NOW.plus(Duration.ofMinutes(10));
        assertThat(WebhookSignature.verify(SECRET, Long.toString(capturedAt), BODY, signature, tenMinutesLater,
                WebhookSignature.DEFAULT_TOLERANCE)).isFalse();
    }

    @Test
    void secretsAreRandomAndMarked() {
        SecureRandom random = new SecureRandom();
        String first = WebhookSignature.newSecret(random);

        assertThat(first).startsWith("whsec_").hasSize(49);
        assertThat(WebhookSignature.newSecret(random)).isNotEqualTo(first);
    }
}
