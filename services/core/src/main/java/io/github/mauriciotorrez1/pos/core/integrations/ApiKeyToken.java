package io.github.mauriciotorrez1.pos.core.integrations;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.security.SecureRandom;
import java.util.Base64;
import java.util.HexFormat;
import java.util.Optional;
import java.util.UUID;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * The text of an API key (ADR 0157): {@code posk_<tenantId>_<secret>}, where the secret is 256 random bits in base64url.
 * The business travels inside the key, as in the device credential (ADR 0054), because row-level security needs the
 * business before the key can be found. Only the SHA-256 of the whole key is stored.
 */
public final class ApiKeyToken {

    /** What every key starts with, so a leaked key is easy to recognize and to scan for. */
    public static final String MARK = "posk_";

    private static final int SECRET_BYTES = 32;
    private static final int PREFIX_CHARS = 8;
    private static final Pattern FORMAT = Pattern.compile(
            "^posk_([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})_([A-Za-z0-9_-]{43})$");

    private ApiKeyToken() {
    }

    /**
     * Creates a key for a business.
     *
     * @param tenantId the business
     * @param random   the source of randomness
     * @return the key, to show once
     */
    public static String generate(UUID tenantId, SecureRandom random) {
        byte[] secret = new byte[SECRET_BYTES];
        random.nextBytes(secret);
        return MARK + tenantId + "_" + Base64.getUrlEncoder().withoutPadding().encodeToString(secret);
    }

    /**
     * Reads the business out of a key without checking it.
     *
     * @param key the text received
     * @return the business, or empty if the text does not have the shape of {@link #generate}
     */
    public static Optional<UUID> tenantOf(String key) {
        Matcher matcher = matcher(key);
        return matcher == null ? Optional.empty() : Optional.of(UUID.fromString(matcher.group(1)));
    }

    /**
     * The part of a key the owner sees in the list: the mark and the first characters of the secret.
     *
     * @param key a key made by {@link #generate}
     * @return the prefix, such as {@code posk_Ab3dE6gH}
     * @throws IllegalArgumentException if the text is not a key
     */
    public static String prefixOf(String key) {
        Matcher matcher = matcher(key);
        if (matcher == null) {
            throw new IllegalArgumentException("Not an API key");
        }
        return MARK + matcher.group(2).substring(0, PREFIX_CHARS);
    }

    /**
     * Hashes a key for storage and lookup.
     *
     * @param key the whole key
     * @return the lowercase hexadecimal SHA-256
     */
    public static String hash(String key) {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(key.getBytes(StandardCharsets.UTF_8)));
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException("SHA-256 is required by the Java platform", e);
        }
    }

    private static Matcher matcher(String key) {
        if (key == null) {
            return null;
        }
        Matcher matcher = FORMAT.matcher(key);
        return matcher.matches() ? matcher : null;
    }
}
