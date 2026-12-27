package io.github.mauriciotorrez1.pos.core.integrations;

import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.time.Duration;
import java.time.Instant;
import java.util.Base64;
import java.util.HexFormat;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

/**
 * Signs and verifies the deliveries of the webhooks (ADR 0154). The signature is
 * {@code v1=<hex HMAC-SHA256(secret, timestamp + "." + body)>}, sent in {@value #SIGNATURE_HEADER} with the Unix
 * timestamp in {@value #TIMESTAMP_HEADER}. Because the timestamp is signed, a receiver that refuses old timestamps also
 * refuses a delivery that someone captured and sends again (a replay).
 */
public final class WebhookSignature {

    /** The header with the signature. */
    public static final String SIGNATURE_HEADER = "Pos-Webhook-Signature";
    /** The header with the Unix time, in seconds, that the signature covers. */
    public static final String TIMESTAMP_HEADER = "Pos-Webhook-Timestamp";
    /** How old a timestamp a receiver should still accept. */
    public static final Duration DEFAULT_TOLERANCE = Duration.ofMinutes(5);

    private static final String VERSION = "v1=";
    private static final String SECRET_MARK = "whsec_";

    private WebhookSignature() {
    }

    /**
     * Creates a signing secret: {@code whsec_} and 256 random bits in base64url.
     *
     * @param random the source of randomness
     * @return the secret, to show once
     */
    public static String newSecret(SecureRandom random) {
        byte[] bytes = new byte[32];
        random.nextBytes(bytes);
        return SECRET_MARK + Base64.getUrlEncoder().withoutPadding().encodeToString(bytes);
    }

    /**
     * Signs a body.
     *
     * @param secret    the signing secret of the endpoint
     * @param timestamp the Unix time in seconds, sent in {@value #TIMESTAMP_HEADER}
     * @param body      the exact bytes of the body, as UTF-8 text
     * @return the value of {@value #SIGNATURE_HEADER}
     */
    public static String sign(String secret, long timestamp, String body) {
        try {
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(secret.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
            byte[] digest = mac.doFinal((timestamp + "." + body).getBytes(StandardCharsets.UTF_8));
            return VERSION + HexFormat.of().formatHex(digest);
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException("HmacSHA256 is required by the Java platform", e);
        }
    }

    /**
     * Verifies a delivery the way a receiver should: the timestamp is recent and the signature matches, compared in
     * constant time so its time tells nothing about the right value.
     *
     * @param secret    the signing secret of the endpoint
     * @param timestamp the value of {@value #TIMESTAMP_HEADER}
     * @param body      the body received
     * @param signature the value of {@value #SIGNATURE_HEADER}
     * @param now       the current time of the receiver
     * @param tolerance how old a timestamp may be
     * @return {@code true} if the delivery is authentic and recent
     */
    public static boolean verify(String secret, String timestamp, String body, String signature, Instant now, Duration tolerance) {
        if (secret == null || timestamp == null || body == null || signature == null) {
            return false;
        }
        long seconds;
        try {
            seconds = Long.parseLong(timestamp);
        } catch (NumberFormatException notANumber) {
            return false;
        }
        if (Math.abs(now.getEpochSecond() - seconds) > tolerance.toSeconds()) {
            return false;
        }
        byte[] expected = sign(secret, seconds, body).getBytes(StandardCharsets.UTF_8);
        return MessageDigest.isEqual(expected, signature.getBytes(StandardCharsets.UTF_8));
    }
}
