package io.github.mauriciotorrez1.pos.core.identity;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.security.SecureRandom;
import java.util.HexFormat;
import java.util.Locale;
import java.util.Optional;
import java.util.regex.Pattern;

/**
 * The short key a register types or scans to join a business (ADR 0117): 8 characters of Crockford's base32 without
 * I, L, O and U, shown as {@code K7M4-Q2XP}. It has 40 random bits, so it is only safe together with its 15-minute
 * life, its single use and the attempt limit of {@link EnrollmentAttemptGuard}. Only its SHA-256 is stored.
 */
public final class EnrollmentKey {

    /** The characters of a key: nothing to confuse when someone reads it aloud or types it. */
    static final String ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

    /** How many characters a key has, without the dash. */
    static final int LENGTH = 8;

    private static final Pattern NORMALIZED = Pattern.compile("[0-9A-HJKMNP-TV-Z]{" + LENGTH + "}");

    private EnrollmentKey() {
    }

    /**
     * Draws a new key.
     *
     * @param random the source of randomness, a {@link SecureRandom}
     * @return the key without the dash, such as {@code K7M4Q2XP}
     */
    public static String generate(SecureRandom random) {
        StringBuilder key = new StringBuilder(LENGTH);
        for (int i = 0; i < LENGTH; i++) {
            key.append(ALPHABET.charAt(random.nextInt(ALPHABET.length())));
        }
        return key.toString();
    }

    /**
     * Turns what a person typed into the stored form: uppercase, without dashes or spaces.
     *
     * @param typed the key as typed or scanned, may be null
     * @return the key, or empty if it cannot be a key
     */
    public static Optional<String> normalize(String typed) {
        if (typed == null) {
            return Optional.empty();
        }
        String key = typed.replace("-", "").replace(" ", "").strip().toUpperCase(Locale.ROOT);
        return NORMALIZED.matcher(key).matches() ? Optional.of(key) : Optional.empty();
    }

    /**
     * Formats a key to show it.
     *
     * @param key a normalized key
     * @return the key with a dash in the middle, such as {@code K7M4-Q2XP}
     */
    public static String format(String key) {
        return key.substring(0, LENGTH / 2) + "-" + key.substring(LENGTH / 2);
    }

    /**
     * Hashes a key for storage and lookup.
     *
     * @param key a normalized key
     * @return the lowercase hexadecimal SHA-256
     */
    public static String hash(String key) {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(key.getBytes(StandardCharsets.UTF_8)));
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException("SHA-256 is required by the Java platform", e);
        }
    }
}
