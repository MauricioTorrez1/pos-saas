package io.github.mauriciotorrez1.pos.security;

import com.nimbusds.jose.JOSEException;
import com.nimbusds.jose.JWSAlgorithm;
import com.nimbusds.jose.jwk.Curve;
import com.nimbusds.jose.jwk.ECKey;
import com.nimbusds.jose.jwk.KeyOperation;
import com.nimbusds.jose.jwk.KeyUse;
import com.nimbusds.jose.jwk.OctetSequenceKey;
import com.nimbusds.jose.jwk.gen.ECKeyGenerator;
import io.github.mauriciotorrez1.pos.db.PostgresTestConfiguration;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.time.Duration;
import java.util.Set;
import java.util.UUID;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.annotation.Bean;
import org.springframework.test.context.DynamicPropertyRegistrar;
import org.testcontainers.containers.Container.ExecResult;
import org.testcontainers.containers.GenericContainer;
import org.testcontainers.containers.Network;
import org.testcontainers.containers.wait.strategy.Wait;
import org.testcontainers.postgresql.PostgreSQLContainer;
import org.testcontainers.utility.MountableFile;

/**
 * Starts the same {@code supabase/auth} (GoTrue) image as {@code infra/compose}, against the test PostgreSQL and
 * prepared by the same {@code setup-database.sql}, with the production settings that matter to the core: ES256
 * tokens, the access token hook of V32, invitation only and TOTP (AUTH-06, ADR 0125). The core then trusts it as
 * its one issuer, so the tests use real Supabase tokens.
 */
@TestConfiguration(proxyBeanMethods = false)
public class SupabaseAuthTestConfiguration {

    static final String IMAGE = "supabase/auth:v2.200.0";

    /** The issuer GoTrue writes in {@code iss}; the core reads the JWKS through the mapped port instead. */
    static final String ISSUER = "http://supabase-auth.test:9999";

    private static final int PORT = 9999;
    private static final String DB_PASSWORD = "supabase-auth-test-password";
    private static final Path SETUP_FILE = Path.of("../../infra/compose/supabase-auth/setup-database.sql").toAbsolutePath().normalize();

    /** Verifies the service_role key only, like the legacy secret of a Supabase project; at least 32 bytes for HS256. */
    private final String jwtSecret = UUID.randomUUID() + "-" + UUID.randomUUID();
    private final ECKey signingKey = newSigningKey();

    @Bean
    GenericContainer<?> supabaseAuth(PostgreSQLContainer postgres) {
        prepareDatabase(postgres);
        String database = "postgres://supabase_auth_admin:" + DB_PASSWORD + "@" + PostgresTestConfiguration.networkAlias(postgres)
                + ":5432/" + postgres.getDatabaseName() + "?sslmode=disable";
        return new GenericContainer<>(IMAGE)
                .withNetwork(Network.SHARED)
                .withEnv("GOTRUE_API_HOST", "0.0.0.0")
                .withEnv("PORT", String.valueOf(PORT))
                .withEnv("API_EXTERNAL_URL", ISSUER)
                .withEnv("GOTRUE_DB_DRIVER", "postgres")
                .withEnv("GOTRUE_DB_DATABASE_URL", database)
                .withEnv("GOTRUE_SITE_URL", "http://localhost:3000")
                .withEnv("GOTRUE_JWT_ISSUER", ISSUER)
                .withEnv("GOTRUE_JWT_AUD", "authenticated")
                .withEnv("GOTRUE_JWT_DEFAULT_GROUP_NAME", "authenticated")
                .withEnv("GOTRUE_JWT_ADMIN_ROLES", "service_role")
                .withEnv("GOTRUE_JWT_EXP", "600")
                .withEnv("GOTRUE_JWT_SECRET", jwtSecret)
                .withEnv("GOTRUE_JWT_KEYS", jwtKeys())
                .withEnv("GOTRUE_DISABLE_SIGNUP", "true")
                .withEnv("GOTRUE_MAILER_AUTOCONFIRM", "false")
                .withEnv("GOTRUE_PASSWORD_MIN_LENGTH", "12")
                .withEnv("GOTRUE_MFA_TOTP_ENROLL_ENABLED", "true")
                .withEnv("GOTRUE_MFA_TOTP_VERIFY_ENABLED", "true")
                .withEnv("GOTRUE_HOOK_CUSTOM_ACCESS_TOKEN_ENABLED", "true")
                .withEnv("GOTRUE_HOOK_CUSTOM_ACCESS_TOKEN_URI", "pg-functions://postgres/public/custom_access_token_hook")
                // No e-mail leaves a test: users are created confirmed through the admin API.
                .withEnv("GOTRUE_SMTP_HOST", "localhost")
                .withEnv("GOTRUE_SMTP_PORT", "2500")
                .withEnv("GOTRUE_SMTP_ADMIN_EMAIL", "no-reply@pos.test")
                // Every test signs in from the same address; production keeps the default limits.
                .withEnv("GOTRUE_RATE_LIMIT_TOKEN_REFRESH", "100000")
                .withEnv("GOTRUE_RATE_LIMIT_VERIFY", "100000")
                .withExposedPorts(PORT)
                .waitingFor(Wait.forHttp("/health").forPort(PORT).withStartupTimeout(Duration.ofMinutes(2)));
    }

    @Bean
    DynamicPropertyRegistrar supabaseAuthProperties(GenericContainer<?> supabaseAuth) {
        return registry -> {
            registry.add("core.auth.issuer-uri", () -> ISSUER);
            registry.add("core.auth.jwk-set-uri", () -> baseUrl(supabaseAuth) + "/.well-known/jwks.json");
        };
    }

    @Bean
    SupabaseAuthTestClient supabaseAuthClient(GenericContainer<?> supabaseAuth) {
        return new SupabaseAuthTestClient(baseUrl(supabaseAuth), jwtSecret.getBytes(StandardCharsets.UTF_8));
    }

    /** Runs the setup script of Compose inside the PostgreSQL container, as its superuser, before GoTrue migrates. */
    private static void prepareDatabase(PostgreSQLContainer postgres) {
        // Spring starts container beans once they are initialized; this one is needed earlier. start() is idempotent.
        postgres.start();
        postgres.copyFileToContainer(MountableFile.forHostPath(SETUP_FILE), "/tmp/setup-database.sql");
        try {
            ExecResult result = postgres.execInContainer("psql", "--username=" + postgres.getUsername(),
                    "--dbname=" + postgres.getDatabaseName(), "-v", "auth_db_password=" + DB_PASSWORD,
                    "-f", "/tmp/setup-database.sql");
            if (result.getExitCode() != 0) {
                throw new IllegalStateException("setup-database.sql failed: " + result.getStderr());
            }
        } catch (IOException e) {
            throw new IllegalStateException("Could not run setup-database.sql", e);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new IllegalStateException("Interrupted while running setup-database.sql", e);
        }
    }

    /** The JWKs of GoTrue: the ES256 key that signs, then the HS256 secret that only verifies the service_role key. */
    private String jwtKeys() {
        OctetSequenceKey legacy = new OctetSequenceKey.Builder(jwtSecret.getBytes(StandardCharsets.UTF_8))
                .keyID("test-hs256").algorithm(JWSAlgorithm.HS256).keyOperations(Set.of(KeyOperation.VERIFY)).build();
        return "[" + signingKey.toJSONString() + "," + legacy.toJSONString() + "]";
    }

    private static ECKey newSigningKey() {
        try {
            return new ECKeyGenerator(Curve.P_256).keyID("test-es256").keyUse(KeyUse.SIGNATURE).algorithm(JWSAlgorithm.ES256)
                    .keyOperations(Set.of(KeyOperation.SIGN, KeyOperation.VERIFY)).generate();
        } catch (JOSEException e) {
            throw new IllegalStateException("Could not generate the ES256 test key", e);
        }
    }

    private static String baseUrl(GenericContainer<?> supabaseAuth) {
        return "http://" + supabaseAuth.getHost() + ":" + supabaseAuth.getMappedPort(PORT);
    }
}
