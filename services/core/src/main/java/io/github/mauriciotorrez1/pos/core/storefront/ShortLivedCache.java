package io.github.mauriciotorrez1.pos.core.storefront;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.Supplier;

/**
 * Keeps answers of the public storefront for a few seconds, so a thousand visits to the same page cost one query
 * (ADR 0155). It lives in the memory of one instance and is bounded, so a flood of different searches cannot exhaust
 * the memory: when full, it drops what expired and, if still full, simply stops keeping new answers.
 *
 * @param <V> the kind of answer kept
 */
final class ShortLivedCache<V> {

    private final Duration lifetime;
    private final int maxEntries;
    private final Clock clock;
    private final Map<String, Entry<V>> entries = new ConcurrentHashMap<>();

    private record Entry<V>(V value, Instant expiresAt) {
    }

    /**
     * Creates a cache.
     *
     * @param lifetime how long an answer is kept
     * @param maxEntries the most answers kept at once
     * @param clock where the time comes from
     */
    ShortLivedCache(Duration lifetime, int maxEntries, Clock clock) {
        this.lifetime = lifetime;
        this.maxEntries = maxEntries;
        this.clock = clock;
    }

    /**
     * Returns the answer kept for a key, or computes and keeps a new one.
     *
     * @param key what identifies the answer
     * @param compute how to compute it when absent or expired; an exception is not kept
     * @return the answer
     */
    V get(String key, Supplier<V> compute) {
        Instant now = clock.instant();
        Entry<V> kept = entries.get(key);
        if (kept != null && now.isBefore(kept.expiresAt())) {
            return kept.value();
        }
        V value = compute.get();
        if (entries.size() >= maxEntries) {
            entries.values().removeIf(entry -> !now.isBefore(entry.expiresAt()));
        }
        if (entries.size() < maxEntries) {
            entries.put(key, new Entry<>(value, now.plus(lifetime)));
        }
        return value;
    }

    /** Forgets every answer, so a change of the owner shows at once on this instance. */
    void clear() {
        entries.clear();
    }
}
