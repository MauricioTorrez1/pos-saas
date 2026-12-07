package io.github.mauriciotorrez1.pos.core.invoicing;

import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.Base64;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

/**
 * Signs what the public self-invoicing portal hands out and later receives back: bot challenges and download links
 * (ADR 0091). A signature proves the core issued the text, so neither needs a table.
 */
@Component
class SelfInvoiceSigner {

    private static final Logger LOG = LoggerFactory.getLogger(SelfInvoiceSigner.class);
    private static final String ALGORITHM = "HmacSHA256";
    private static final int MINIMUM_SECRET_LENGTH = 32;
    private static final int RANDOM_KEY_BYTES = 32;
    private static final Base64.Encoder BASE64 = Base64.getUrlEncoder().withoutPadding();

    private final byte[] key;

    SelfInvoiceSigner(@Value("${self-invoice.secret:}") String secret) {
        if (secret == null || secret.isBlank()) {
            LOG.warn("SELF_INVOICE_SECRET is not set: the portal signs with a random key, so its links end on restart");
            this.key = new byte[RANDOM_KEY_BYTES];
            new SecureRandom().nextBytes(this.key);
        } else if (secret.length() < MINIMUM_SECRET_LENGTH) {
            throw new IllegalStateException("SELF_INVOICE_SECRET must have at least " + MINIMUM_SECRET_LENGTH + " characters");
        } else {
            this.key = secret.getBytes(StandardCharsets.UTF_8);
        }
    }

    /**
     * Signs a text.
     *
     * @param payload the text, which must not contain a dot-free signature of its own
     * @return the signature in URL-safe base 64
     */
    String sign(String payload) {
        try {
            Mac mac = Mac.getInstance(ALGORITHM);
            mac.init(new SecretKeySpec(key, ALGORITHM));
            return BASE64.encodeToString(mac.doFinal(payload.getBytes(StandardCharsets.UTF_8)));
        } catch (GeneralSecurityException unavailable) {
            throw new IllegalStateException("HMAC-SHA256 is not available", unavailable);
        }
    }

    /**
     * Checks a signature in constant time, so the time taken tells nothing about how much of it was right.
     *
     * @param payload the signed text
     * @param signature the signature received
     * @return whether the core made that signature for that text
     */
    boolean verify(String payload, String signature) {
        if (payload == null || signature == null) {
            return false;
        }
        return MessageDigest.isEqual(sign(payload).getBytes(StandardCharsets.US_ASCII),
                signature.getBytes(StandardCharsets.US_ASCII));
    }
}
