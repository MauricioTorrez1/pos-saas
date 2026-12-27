package io.github.mauriciotorrez1.pos.core.integrations;

import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.SecureRandom;
import java.util.Arrays;
import java.util.Base64;
import javax.crypto.Cipher;
import javax.crypto.Mac;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;

/**
 * Encrypts the signing secrets of the webhooks with AES-256-GCM (ADR 0154). The key never reaches the database: a dump
 * of it alone does not reveal a secret. The key is a dedicated one when the deployment gives it, or else it is derived
 * with HKDF-SHA256 from the password of the database role of the core, which the deployment already holds, so no new
 * secret is needed. The version of the key is stored with each ciphertext.
 */
public final class SecretCipher {

    private static final int NONCE_BYTES = 12;
    private static final int TAG_BITS = 128;
    private static final byte[] HKDF_INFO = "pos-saas webhook signing secret v1".getBytes(StandardCharsets.UTF_8);

    private final SecretKeySpec key;
    private final String version;
    private final SecureRandom random = new SecureRandom();

    private SecretCipher(byte[] key, String version) {
        this.key = key == null ? null : new SecretKeySpec(key, "AES");
        this.version = version;
    }

    /**
     * Creates the cipher of a deployment.
     *
     * @param dedicatedKey a base64 key of 32 bytes, or blank to derive one
     * @param databasePassword the password of the database role, used only when there is no dedicated key
     * @return the cipher
     * @throws IllegalStateException if the dedicated key is not 32 bytes
     */
    public static SecretCipher of(String dedicatedKey, String databasePassword) {
        if (dedicatedKey != null && !dedicatedKey.isBlank()) {
            byte[] decoded = Base64.getDecoder().decode(dedicatedKey.strip());
            if (decoded.length != 32) {
                throw new IllegalStateException("webhooks.encryption-key must be 32 bytes in base64");
            }
            return new SecretCipher(decoded, "key-1");
        }
        if (databasePassword == null || databasePassword.isEmpty()) {
            // A local core without a database password still starts; only the webhooks answer 503.
            return new SecretCipher(null, "none");
        }
        return new SecretCipher(hkdf(databasePassword.getBytes(StandardCharsets.UTF_8)), "db-1");
    }

    /**
     * Returns the version of the key, stored with every ciphertext.
     *
     * @return {@code key-1} for a dedicated key, {@code db-1} for one derived from the database password
     */
    public String version() {
        return version;
    }

    /**
     * Encrypts a secret.
     *
     * @param secret the signing secret
     * @return the nonce followed by the ciphertext and its tag
     * @throws WebhookSecretsUnavailableException if the deployment gave nothing to make a key from
     */
    public byte[] encrypt(String secret) {
        requireKey();
        byte[] nonce = new byte[NONCE_BYTES];
        random.nextBytes(nonce);
        try {
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.ENCRYPT_MODE, key, new GCMParameterSpec(TAG_BITS, nonce));
            byte[] sealed = cipher.doFinal(secret.getBytes(StandardCharsets.UTF_8));
            return ByteBuffer.allocate(NONCE_BYTES + sealed.length).put(nonce).put(sealed).array();
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException("AES-GCM is required by the Java platform", e);
        }
    }

    /**
     * Decrypts a secret.
     *
     * @param ciphertext what {@link #encrypt} returned
     * @param keyVersion the version stored with it
     * @return the signing secret
     * @throws IllegalStateException if it was encrypted with another key, or was changed
     * @throws WebhookSecretsUnavailableException if the deployment gave nothing to make a key from
     */
    public String decrypt(byte[] ciphertext, String keyVersion) {
        requireKey();
        if (!version.equals(keyVersion) || ciphertext.length <= NONCE_BYTES) {
            throw new IllegalStateException("The secret was encrypted with another key");
        }
        try {
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(TAG_BITS, ciphertext, 0, NONCE_BYTES));
            return new String(cipher.doFinal(ciphertext, NONCE_BYTES, ciphertext.length - NONCE_BYTES), StandardCharsets.UTF_8);
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException("The secret could not be decrypted", e);
        }
    }

    private void requireKey() {
        if (key == null) {
            throw new WebhookSecretsUnavailableException();
        }
    }

    /** HKDF-SHA256 (RFC 5869) with an empty salt, one block of output: exactly the 32 bytes of an AES-256 key. */
    private static byte[] hkdf(byte[] inputKeyMaterial) {
        try {
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(new byte[32], "HmacSHA256"));
            byte[] pseudoRandomKey = mac.doFinal(inputKeyMaterial);
            mac.init(new SecretKeySpec(pseudoRandomKey, "HmacSHA256"));
            mac.update(HKDF_INFO);
            mac.update((byte) 1);
            byte[] output = mac.doFinal();
            Arrays.fill(pseudoRandomKey, (byte) 0);
            return output;
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException("HmacSHA256 is required by the Java platform", e);
        }
    }
}
