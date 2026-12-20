package io.github.mauriciotorrez1.pos.core.identity;

import io.github.mauriciotorrez1.pos.ratelimit.AttemptLimiter;
import java.time.Clock;
import java.time.Duration;
import org.springframework.stereotype.Component;

/**
 * Stops guessing of enrollment keys (ADR 0117). Every wrong key counts once for the address it came from and once for
 * the whole core. Ten failures from one address, or fifty in total, close the door for the rest of a 15-minute window,
 * even to a right key. The global limit is the real defense: an address can be faked, but the total cannot.
 */
@Component
public class EnrollmentAttemptGuard {

    /** Length of a window, which is also what the answer asks the register to wait. */
    static final Duration WINDOW = Duration.ofMinutes(15);

    /** Failures one address may have in a window. */
    static final int FAILURES_PER_CLIENT = 10;

    /** Failures the whole core accepts in a window, from every address together. */
    static final int FAILURES_IN_TOTAL = 50;

    private static final String EVERYONE = "*";

    private final AttemptLimiter perClient;
    private final AttemptLimiter inTotal;

    EnrollmentAttemptGuard(Clock clock) {
        this.perClient = new AttemptLimiter(FAILURES_PER_CLIENT, WINDOW, clock);
        this.inTotal = new AttemptLimiter(FAILURES_IN_TOTAL, WINDOW, clock);
    }

    /**
     * Refuses the attempt if its address or the whole core used up its failures.
     *
     * @param client the address of the caller
     * @throws TooManyEnrollmentAttemptsException if the window is closed
     */
    void check(String client) {
        if (perClient.isExhausted(client) || inTotal.isExhausted(EVERYONE)) {
            throw new TooManyEnrollmentAttemptsException(WINDOW);
        }
    }

    /**
     * Counts one wrong, unknown, used or expired key.
     *
     * @param client the address of the caller
     */
    void recordFailure(String client) {
        perClient.tryAcquire(client);
        inTotal.tryAcquire(EVERYONE);
    }
}
