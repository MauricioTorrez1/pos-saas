package io.github.mauriciotorrez1.pos.core.invoicing;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.security.SecureRandom;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.Base64;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

/**
 * The bot check of the public portal (ADR 0091), run by the core itself instead of a third-party CAPTCHA. The core
 * hands out a signed challenge; the browser must find a nonce whose {@code SHA-256(challenge + ":" + nonce)} starts
 * with a number of zero bits. That costs a person's browser about a second and makes every automated request cost
 * the same, while the core checks it with one hash. A challenge expires and works once. The public status page of a
 * repair (F2-24, ADR 0137) uses the same check, so it is part of this module's API.
 */
@Component
public class ProofOfWork {

    /** How long a challenge may be solved and used. */
    static final Duration LIFETIME = Duration.ofMinutes(5);

    private static final int NONCE_BYTES = 16;
    private static final int MAX_NONCE_LENGTH = 32;
    private static final int MAX_TRACKED_CHALLENGES = 100_000;
    private static final Base64.Encoder BASE64 = Base64.getUrlEncoder().withoutPadding();

    private final SelfInvoiceSigner signer;
    private final int bits;
    private final Clock clock;
    private final SecureRandom random = new SecureRandom();
    private final Map<String, Instant> spent = new ConcurrentHashMap<>();

    @Autowired
    ProofOfWork(SelfInvoiceSigner signer, @Value("${self-invoice.proof-of-work-bits:16}") int bits) {
        this(signer, bits, Clock.systemUTC());
    }

    ProofOfWork(SelfInvoiceSigner signer, int bits, Clock clock) {
        if (bits < 0 || bits > 32) {
            throw new IllegalArgumentException("proof-of-work-bits must be between 0 and 32");
        }
        this.signer = signer;
        this.bits = bits;
        this.clock = clock;
    }

    /**
     * A challenge for the browser.
     *
     * @param challenge the text to hash, signed and with its expiry inside
     * @param bits how many leading zero bits the hash must have
     */
    public record Challenge(String challenge, int bits) {
    }

    /**
     * Issues a new challenge.
     *
     * @return the challenge and its difficulty
     */
    public Challenge issue() {
        byte[] nonce = new byte[NONCE_BYTES];
        random.nextBytes(nonce);
        String payload = clock.instant().plus(LIFETIME).getEpochSecond() + "." + bits + "." + BASE64.encodeToString(nonce);
        return new Challenge(payload + "." + signer.sign(payload), bits);
    }

    /**
     * Checks a solved challenge and spends it, so it cannot be used again.
     *
     * @param challenge the challenge as issued
     * @param solution the nonce the browser found
     * @return whether the challenge is the core's, still valid, unused and solved
     */
    public boolean redeem(String challenge, String solution) {
        if (challenge == null || solution == null || solution.isEmpty() || solution.length() > MAX_NONCE_LENGTH) {
            return false;
        }
        String[] parts = challenge.split("\\.");
        if (parts.length != 4) {
            return false;
        }
        String payload = parts[0] + "." + parts[1] + "." + parts[2];
        if (!signer.verify(payload, parts[3])) {
            return false;
        }
        Instant expiry;
        int requiredBits;
        try {
            expiry = Instant.ofEpochSecond(Long.parseLong(parts[0]));
            requiredBits = Integer.parseInt(parts[1]);
        } catch (NumberFormatException malformed) {
            return false;
        }
        Instant now = clock.instant();
        if (!now.isBefore(expiry) || !leadingZeroBits(challenge + ":" + solution, requiredBits)) {
            return false;
        }
        forgetExpired(now);
        return spent.putIfAbsent(challenge, expiry) == null;
    }

    private void forgetExpired(Instant now) {
        if (spent.size() > MAX_TRACKED_CHALLENGES / 2) {
            spent.values().removeIf(expiry -> !now.isBefore(expiry));
        }
        if (spent.size() >= MAX_TRACKED_CHALLENGES) {
            // Only a flood reaches this: every challenge in the map is still valid. Refusing the rest is safe.
            throw new TooManyRequestsException();
        }
    }

    /**
     * Tells whether the SHA-256 of a text starts with a number of zero bits.
     *
     * @param text the text to hash
     * @param zeroBits how many leading bits must be zero
     * @return whether they are
     */
    static boolean leadingZeroBits(String text, int zeroBits) {
        byte[] hash;
        try {
            hash = MessageDigest.getInstance("SHA-256").digest(text.getBytes(StandardCharsets.UTF_8));
        } catch (NoSuchAlgorithmException unavailable) {
            throw new IllegalStateException("SHA-256 is not available", unavailable);
        }
        int remaining = zeroBits;
        for (byte value : hash) {
            if (remaining <= 0) {
                return true;
            }
            int unsigned = value & 0xFF;
            if (remaining >= 8) {
                if (unsigned != 0) {
                    return false;
                }
                remaining -= 8;
            } else {
                return (unsigned >>> (8 - remaining)) == 0;
            }
        }
        return remaining <= 0;
    }

    /** Thrown when the portal is flooded beyond what the core keeps track of. */
    public static class TooManyRequestsException extends RuntimeException {

        TooManyRequestsException() {
            super("Too many self-invoicing requests");
        }
    }
}
