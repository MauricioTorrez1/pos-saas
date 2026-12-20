package io.github.mauriciotorrez1.pos.core.identity;

import java.time.Duration;

/** Too many wrong enrollment keys arrived in a short time, so even a right one waits (ADR 0117). */
public class TooManyEnrollmentAttemptsException extends RuntimeException {

    private final Duration retryAfter;

    /**
     * Creates the exception.
     *
     * @param retryAfter how long the caller should wait before trying again
     */
    public TooManyEnrollmentAttemptsException(Duration retryAfter) {
        super("Too many enrollment attempts. Try again later.");
        this.retryAfter = retryAfter;
    }

    /** @return how long the caller should wait before trying again */
    public Duration retryAfter() {
        return retryAfter;
    }
}
