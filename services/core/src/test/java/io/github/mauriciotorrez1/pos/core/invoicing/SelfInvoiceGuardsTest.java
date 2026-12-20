package io.github.mauriciotorrez1.pos.core.invoicing;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import io.github.mauriciotorrez1.pos.ratelimit.AttemptLimiter;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.Test;

/** The pieces of the self-invoicing portal that need no database: the code, the signature, the bot check, the limiter. */
class SelfInvoiceGuardsTest {

    private static final String SECRET = "test-only-secret-with-at-least-32-characters";

    @Test
    void theCodeIsTheLastSixtyBitsOfTheSaleIdInCrockfordBase32() {
        // The same vectors are checked by the register (self-invoice-code.test.ts) and against PostgreSQL.
        assertThat(SelfInvoiceCode.of(UUID.fromString("01900000-0000-7000-8000-000000000000"))).isEqualTo("000000000000");
        assertThat(SelfInvoiceCode.of(UUID.fromString("01900000-0000-7000-8fff-ffffffffffff"))).isEqualTo("ZZZZZZZZZZZZ");
        assertThat(SelfInvoiceCode.of(UUID.fromString("0192f6d3-1c4b-7a2e-9b3c-5d6e7f8091a2"))).isEqualTo("PF2XDSZR14D2");
    }

    @Test
    void aTypedCodeIgnoresCaseSpacesDashesAndLettersThatLookLikeDigits() {
        assertThat(SelfInvoiceCode.normalize(" pf2x-dszr-14do ")).contains("PF2XDSZR14D0");
        assertThat(SelfInvoiceCode.normalize("IL00-0000-0000")).contains("110000000000");
        assertThat(SelfInvoiceCode.normalize("ABC")).isEmpty();
        assertThat(SelfInvoiceCode.normalize("UUUU-UUUU-UUUU")).isEmpty();
        assertThat(SelfInvoiceCode.normalize(null)).isEmpty();
    }

    @Test
    void aSignatureOnlyMatchesItsOwnTextAndKey() {
        SelfInvoiceSigner signer = new SelfInvoiceSigner(SECRET);
        String signature = signer.sign("tenant.invoice.123");

        assertThat(signer.verify("tenant.invoice.123", signature)).isTrue();
        assertThat(signer.verify("tenant.invoice.124", signature)).isFalse();
        assertThat(new SelfInvoiceSigner(SECRET + "x").verify("tenant.invoice.123", signature)).isFalse();
        assertThatThrownBy(() -> new SelfInvoiceSigner("short")).isInstanceOf(IllegalStateException.class);
    }

    @Test
    void aSolvedChallengeWorksOnceAndOnlyBeforeItExpires() {
        MutableClock clock = new MutableClock(Instant.parse("2026-12-05T18:00:00Z"));
        ProofOfWork proofOfWork = new ProofOfWork(new SelfInvoiceSigner(SECRET), 8, clock);

        ProofOfWork.Challenge first = proofOfWork.issue();
        String solution = solve(first);
        assertThat(proofOfWork.redeem(first.challenge(), "not-a-solution-" + solution)).isFalse();
        assertThat(proofOfWork.redeem(first.challenge(), solution)).isTrue();
        assertThat(proofOfWork.redeem(first.challenge(), solution)).as("spent").isFalse();

        ProofOfWork.Challenge second = proofOfWork.issue();
        clock.advance(ProofOfWork.LIFETIME);
        assertThat(proofOfWork.redeem(second.challenge(), solve(second))).as("expired").isFalse();
    }

    @Test
    void aChallengeWithItsDifficultyLoweredIsRefused() {
        ProofOfWork proofOfWork = new ProofOfWork(new SelfInvoiceSigner(SECRET), 12, Clock.systemUTC());
        String[] parts = proofOfWork.issue().challenge().split("\\.");
        String forged = parts[0] + ".0." + parts[2] + "." + parts[3];

        assertThat(proofOfWork.redeem(forged, "1")).isFalse();
    }

    @Test
    void leadingZeroBitsAreCountedBitByBit() {
        // SHA-256("abc") starts with 0xba: no leading zero bit.
        assertThat(ProofOfWork.leadingZeroBits("abc", 0)).isTrue();
        assertThat(ProofOfWork.leadingZeroBits("abc", 1)).isFalse();
    }

    @Test
    void theLimiterRefusesPastTheAllowanceUntilTheWindowEnds() {
        MutableClock clock = new MutableClock(Instant.parse("2026-12-05T18:00:00Z"));
        AttemptLimiter limiter = new AttemptLimiter(2, Duration.ofMinutes(1), clock);

        assertThat(limiter.tryAcquire("a")).isTrue();
        assertThat(limiter.isExhausted("a")).isFalse();
        assertThat(limiter.tryAcquire("a")).isTrue();
        assertThat(limiter.isExhausted("a")).isTrue();
        assertThat(limiter.tryAcquire("a")).isFalse();
        assertThat(limiter.tryAcquire("b")).as("another key").isTrue();

        clock.advance(Duration.ofMinutes(1));
        assertThat(limiter.tryAcquire("a")).isTrue();
    }

    /** Finds a nonce the way the browser does. */
    static String solve(ProofOfWork.Challenge challenge) {
        for (long nonce = 0; ; nonce++) {
            if (ProofOfWork.leadingZeroBits(challenge.challenge() + ":" + nonce, challenge.bits())) {
                return Long.toString(nonce);
            }
        }
    }

    /** A clock the test moves by hand. */
    static final class MutableClock extends Clock {

        private final AtomicReference<Instant> now;

        MutableClock(Instant start) {
            this.now = new AtomicReference<>(start);
        }

        void advance(Duration duration) {
            now.updateAndGet(instant -> instant.plus(duration));
        }

        @Override
        public ZoneOffset getZone() {
            return ZoneOffset.UTC;
        }

        @Override
        public Clock withZone(java.time.ZoneId zone) {
            return this;
        }

        @Override
        public Instant instant() {
            return now.get();
        }
    }
}
