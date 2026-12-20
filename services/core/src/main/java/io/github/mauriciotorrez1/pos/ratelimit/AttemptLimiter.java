package io.github.mauriciotorrez1.pos.ratelimit;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

/**
 * Counts attempts per key in fixed windows and says when a key used up its allowance (rate limiting). It lives in the
 * memory of one instance: enough for the small core of ADR 0081, and a restart only forgives some attempts. The map is
 * bounded, so a flood of different keys cannot exhaust the memory. The self-invoicing portal (ADR 0091) and the
 * enrollment of registers (ADR 0117) share it.
 */
public final class AttemptLimiter {

    private static final int MAX_KEYS = 50_000;

    private final int allowance;
    private final Duration window;
    private final Clock clock;
    private final Map<String, Window> windows = new ConcurrentHashMap<>();

    private record Window(Instant start, int count) {
    }

    /**
     * Creates a limiter.
     *
     * @param allowance attempts allowed per key in each window
     * @param window length of a window
     * @param clock where the time comes from
     */
    public AttemptLimiter(int allowance, Duration window, Clock clock) {
        this.allowance = allowance;
        this.window = window;
        this.clock = clock;
    }

    /**
     * Counts one attempt of a key.
     *
     * @param key who or what attempts
     * @return whether the attempt is within the allowance
     */
    public boolean tryAcquire(String key) {
        Instant now = clock.instant();
        if (windows.size() >= MAX_KEYS) {
            windows.values().removeIf(open -> !now.isBefore(open.start().plus(window)));
            if (windows.size() >= MAX_KEYS) {
                return false;
            }
        }
        Window updated = windows.compute(key, (ignored, current) ->
                current == null || !now.isBefore(current.start().plus(window))
                        ? new Window(now, 1)
                        : new Window(current.start(), current.count() + 1));
        return updated.count() <= allowance;
    }

    /**
     * Tells whether a key has used up its allowance, without counting an attempt.
     *
     * @param key who or what attempts
     * @return whether a new attempt would be refused
     */
    public boolean isExhausted(String key) {
        Window current = windows.get(key);
        return current != null && clock.instant().isBefore(current.start().plus(window)) && current.count() >= allowance;
    }
}
