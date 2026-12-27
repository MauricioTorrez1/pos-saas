package io.github.mauriciotorrez1.pos.core.integrations;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.nio.charset.StandardCharsets;
import java.util.Base64;
import org.junit.jupiter.api.Test;

/** The signing secrets are stored encrypted, never in clear (ADR 0157). */
class SecretCipherTest {

    private static final String SECRET = "whsec_0123456789abcdefghijklmnopqrstuvwxyzABCDEFG";

    @Test
    void aSecretComesBackAndTheCiphertextDoesNotShowIt() {
        SecretCipher cipher = SecretCipher.of("", "database-password");
        byte[] sealed = cipher.encrypt(SECRET);

        assertThat(new String(sealed, StandardCharsets.ISO_8859_1)).doesNotContain("whsec_");
        assertThat(cipher.decrypt(sealed, cipher.version())).isEqualTo(SECRET);
        assertThat(cipher.version()).isEqualTo("db-1");
        assertThat(cipher.encrypt(SECRET)).as("a fresh nonce every time").isNotEqualTo(sealed);
    }

    @Test
    void anotherPasswordOrADedicatedKeyCannotReadIt() {
        byte[] sealed = SecretCipher.of(null, "database-password").encrypt(SECRET);
        SecretCipher otherPassword = SecretCipher.of(null, "another-password");
        SecretCipher dedicated = SecretCipher.of(Base64.getEncoder().encodeToString(new byte[32]), "database-password");

        assertThatThrownBy(() -> otherPassword.decrypt(sealed, "db-1")).isInstanceOf(IllegalStateException.class);
        assertThat(dedicated.version()).isEqualTo("key-1");
        assertThatThrownBy(() -> dedicated.decrypt(sealed, "db-1")).isInstanceOf(IllegalStateException.class);
    }

    @Test
    void aTamperedCiphertextIsRefused() {
        SecretCipher cipher = SecretCipher.of(null, "database-password");
        byte[] sealed = cipher.encrypt(SECRET);
        sealed[sealed.length - 1] ^= 1;

        assertThatThrownBy(() -> cipher.decrypt(sealed, "db-1")).isInstanceOf(IllegalStateException.class);
    }

    @Test
    void withoutAnythingToMakeAKeyTheWebhooksAreUnavailableButTheCoreStarts() {
        SecretCipher none = SecretCipher.of("", "");

        assertThatThrownBy(() -> none.encrypt(SECRET)).isInstanceOf(WebhookSecretsUnavailableException.class);
        assertThatThrownBy(() -> SecretCipher.of(Base64.getEncoder().encodeToString(new byte[16]), "x"))
                .isInstanceOf(IllegalStateException.class);
    }
}
