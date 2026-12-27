package io.github.mauriciotorrez1.pos.core.integrations;

import java.time.Duration;
import org.springframework.boot.context.properties.ConfigurationProperties;

/**
 * The settings of the outgoing webhooks (ADR 0154), under {@code webhooks.*}.
 *
 * @param maxAttempts       how many times one delivery is tried before it is given up
 * @param firstRetry        the wait after the first failure; each next one doubles it
 * @param maxRetry          the longest wait between two attempts
 * @param disableAfter      how many failed attempts in a row turn an endpoint off
 * @param batch             how many deliveries of one business one round sends
 * @param connectTimeout    how long to wait for a connection
 * @param requestTimeout    how long to wait for the answer
 * @param encryptionKey     a dedicated base64 key of 32 bytes for the signing secrets, or blank to derive one
 * @param allowLocalTargets {@code true} only in the tests of the core, to deliver to a local HTTP receiver
 */
@ConfigurationProperties("webhooks")
public record WebhookProperties(Integer maxAttempts, Duration firstRetry, Duration maxRetry, Integer disableAfter,
                                Integer batch, Duration connectTimeout, Duration requestTimeout, String encryptionKey,
                                boolean allowLocalTargets) {

    /** Fills the defaults of anything not set. */
    public WebhookProperties {
        maxAttempts = maxAttempts == null ? 8 : maxAttempts;
        firstRetry = firstRetry == null ? Duration.ofSeconds(30) : firstRetry;
        maxRetry = maxRetry == null ? Duration.ofHours(6) : maxRetry;
        disableAfter = disableAfter == null ? 15 : disableAfter;
        batch = batch == null ? 20 : batch;
        connectTimeout = connectTimeout == null ? Duration.ofSeconds(5) : connectTimeout;
        requestTimeout = requestTimeout == null ? Duration.ofSeconds(10) : requestTimeout;
    }

    /**
     * The wait before the next attempt, doubling from {@link #firstRetry()} up to {@link #maxRetry()} (exponential
     * backoff).
     *
     * @param attemptsSoFar the attempts already made, at least 1
     * @return the wait
     */
    public Duration backoffAfter(int attemptsSoFar) {
        int doublings = Math.min(Math.max(attemptsSoFar - 1, 0), 30);
        Duration wait = firstRetry.multipliedBy(1L << doublings);
        return wait.compareTo(maxRetry) > 0 ? maxRetry : wait;
    }
}
