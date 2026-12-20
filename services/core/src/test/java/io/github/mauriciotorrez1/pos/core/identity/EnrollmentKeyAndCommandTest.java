package io.github.mauriciotorrez1.pos.core.identity;

import static org.assertj.core.api.Assertions.assertThat;

import com.google.zxing.common.BitMatrix;
import java.io.ByteArrayOutputStream;
import java.io.PrintStream;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;
import org.junit.jupiter.api.Test;

/** The short key and the parts of the operator command that need no database (E1-82, ADR 0117). */
class EnrollmentKeyAndCommandTest {

    @Test
    void keysUseOnlyTheUnambiguousAlphabetAndRarelyRepeat() {
        SecureRandom random = new SecureRandom();
        Set<String> keys = new HashSet<>();
        for (int i = 0; i < 2_000; i++) {
            String key = EnrollmentKey.generate(random);
            assertThat(key).hasSize(8).matches("[0-9A-HJKMNP-TV-Z]{8}");
            keys.add(key);
        }
        assertThat(keys).hasSizeGreaterThan(1_990);
    }

    @Test
    void typedKeysAreNormalizedAndAnythingElseIsRefused() {
        assertThat(EnrollmentKey.normalize(" k7m4-q2xp ")).contains("K7M4Q2XP");
        assertThat(EnrollmentKey.normalize("K7M4 Q2XP")).contains("K7M4Q2XP");
        assertThat(EnrollmentKey.normalize("K7M4-Q2XI")).as("I is not in the alphabet").isEmpty();
        assertThat(EnrollmentKey.normalize("K7M4-Q2X")).isEmpty();
        assertThat(EnrollmentKey.normalize(null)).isEmpty();
        assertThat(EnrollmentKey.format("K7M4Q2XP")).isEqualTo("K7M4-Q2XP");
        assertThat(EnrollmentKey.hash("K7M4Q2XP")).matches("[0-9a-f]{64}");
    }

    @Test
    void theQrHoldsTheCoreAndTheKeyAfterTheHashSign() {
        assertThat(StoreBootstrapCommand.qrPayload("https://core.example.com", "K7M4-Q2XP")).isEqualTo("https://core.example.com#K7M4-Q2XP");
    }

    @Test
    void onlyAnHttpsCoreOrThisComputerIsAccepted() {
        assertThat(StoreBootstrapCommand.coreUrlOf("https://pos-core-1.us-east1.run.app/")).contains("https://pos-core-1.us-east1.run.app");
        assertThat(StoreBootstrapCommand.coreUrlOf("http://127.0.0.1:8080")).contains("http://127.0.0.1:8080");
        assertThat(StoreBootstrapCommand.coreUrlOf("http://pos-core-1.us-east1.run.app")).isEmpty();
        assertThat(StoreBootstrapCommand.coreUrlOf("https://core.example.com#K7M4")).isEmpty();
        assertThat(StoreBootstrapCommand.coreUrlOf("not a url")).isEmpty();
        assertThat(StoreBootstrapCommand.coreUrlOf(null)).isEmpty();
    }

    @Test
    void withoutThePasswordVariableNothingRunsAndTheUsageSaysWhere() {
        ByteArrayOutputStream err = new ByteArrayOutputStream();
        String[] args = {"--db-url", "jdbc:postgresql://localhost/none", "--db-user", "postgres", "--core-url", "https://core.example.com"};

        int status = StoreBootstrapCommand.run(args, Map.<String, String>of()::get, new PrintStream(new ByteArrayOutputStream()),
                new PrintStream(err, true, StandardCharsets.UTF_8));

        assertThat(status).isEqualTo(2);
        assertThat(err.toString(StandardCharsets.UTF_8)).contains(StoreBootstrapCommand.PASSWORD_VARIABLE);
    }

    @Test
    void aMissingOptionShowsTheUsage() {
        ByteArrayOutputStream err = new ByteArrayOutputStream();

        int status = StoreBootstrapCommand.run(new String[] {"--db-url"}, Map.of("BOOTSTRAP_DB_PASSWORD", "x")::get,
                new PrintStream(new ByteArrayOutputStream()), new PrintStream(err, true, StandardCharsets.UTF_8));

        assertThat(status).isEqualTo(2);
        assertThat(err.toString(StandardCharsets.UTF_8)).contains("Uso:");
    }

    @Test
    void theTextQrPaintsTheLightModulesSoItReadsOnADarkTerminal() {
        BitMatrix matrix = new BitMatrix(2, 2);
        matrix.set(0, 0);
        matrix.set(1, 1);

        String drawn = StoreBootstrapCommand.asText(matrix).strip();

        // Column 0: dark on top, light below; column 1: light on top, dark below.
        assertThat(drawn).isEqualTo("▄▀");
    }
}
