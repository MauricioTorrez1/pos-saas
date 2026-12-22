package io.github.mauriciotorrez1.pos.security;

import com.nimbusds.jose.JOSEException;
import com.nimbusds.jose.JWSAlgorithm;
import com.nimbusds.jose.JWSHeader;
import com.nimbusds.jose.crypto.MACSigner;
import com.nimbusds.jwt.JWTClaimsSet;
import com.nimbusds.jwt.SignedJWT;
import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.ByteBuffer;
import java.security.GeneralSecurityException;
import java.time.Instant;
import java.util.Date;
import java.util.Map;
import java.util.UUID;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/**
 * Talks to the Supabase Auth started for a test: creates confirmed accounts through the admin API, signs them in
 * with a password, enrolls a TOTP factor to reach {@code aal2}, and refreshes sessions, all with the real API.
 */
public class SupabaseAuthTestClient {

    /** Meets the production policy: 12 or more characters with lower and upper case, digits and symbols. */
    static final String PASSWORD = "Test-user-password-1!";

    private static final String BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

    private final String baseUrl;
    private final byte[] jwtSecret;
    private final HttpClient http = HttpClient.newHttpClient();
    private final JsonMapper json = JsonMapper.builder().build();

    SupabaseAuthTestClient(String baseUrl, byte[] jwtSecret) {
        this.baseUrl = baseUrl;
        this.jwtSecret = jwtSecret.clone();
    }

    /** What a sign-in returns: a compact access token and the one-use refresh token of the session. */
    public record Session(String accessToken, String refreshToken) {
    }

    /**
     * Creates a confirmed account with {@link #PASSWORD}, as the owner's invitation would once accepted.
     *
     * @param email the address of the account
     * @return the id of the account, the {@code sub} claim of its tokens
     */
    String createUser(String email) {
        String body = json.writeValueAsString(Map.of("email", email, "password", PASSWORD, "email_confirm", true));
        JsonNode user = send(post("/admin/users", body).header("Authorization", "Bearer " + serviceRoleKey()), 200);
        return user.get("id").asString();
    }

    /**
     * Signs in with e-mail and password. The access token hook decides whether a token is issued.
     *
     * @param email the address of the account
     * @return the session, at {@code aal1}
     */
    Session signIn(String email) {
        return session(send(post("/token?grant_type=password", passwordBody(email)), 200));
    }

    /**
     * Tries to sign in and returns only the HTTP status, for accounts the hook must refuse.
     *
     * @param email the address of the account
     * @return the status code of {@code POST /token}
     */
    int signInStatus(String email) {
        return exchange(post("/token?grant_type=password", passwordBody(email))).statusCode();
    }

    /**
     * Enrolls and verifies a TOTP factor for a signed-in account, which raises its session to {@code aal2}.
     *
     * @param session a session of the account at {@code aal1}
     * @return the new session, at {@code aal2}
     */
    Session enrollTotp(Session session) {
        String bearer = "Bearer " + session.accessToken();
        JsonNode factor = send(post("/factors", "{\"factor_type\":\"totp\",\"friendly_name\":\"test\"}").header("Authorization", bearer), 200);
        String factorId = factor.get("id").asString();
        String secret = factor.get("totp").get("secret").asString();
        JsonNode challenge = send(post("/factors/" + factorId + "/challenge", "{}").header("Authorization", bearer), 200);
        String body = json.writeValueAsString(Map.of("challenge_id", challenge.get("id").asString(), "code", totp(secret, Instant.now())));
        return session(send(post("/factors/" + factorId + "/verify", body).header("Authorization", bearer), 200));
    }

    /**
     * Exchanges a refresh token for a new session at the same assurance level. The hook runs again.
     *
     * @param session the current session
     * @return the new session
     */
    Session refresh(Session session) {
        String body = json.writeValueAsString(Map.of("refresh_token", session.refreshToken()));
        return session(send(post("/token?grant_type=refresh_token", body), 200));
    }

    /** A service_role key signed with the HS256 secret, as the panel will hold one for invitations (AUTH-05). */
    String serviceRoleKey() {
        Instant now = Instant.now();
        JWTClaimsSet claims = new JWTClaimsSet.Builder().claim("role", "service_role")
                .issueTime(Date.from(now)).expirationTime(Date.from(now.plusSeconds(300))).build();
        try {
            SignedJWT jwt = new SignedJWT(new JWSHeader(JWSAlgorithm.HS256), claims);
            jwt.sign(new MACSigner(jwtSecret));
            return jwt.serialize();
        } catch (JOSEException e) {
            throw new IllegalStateException("Could not sign the service_role key", e);
        }
    }

    /**
     * Computes the six-digit code of RFC 6238 (HMAC-SHA1, 30-second steps), as an authenticator app does.
     *
     * @param base32Secret the secret GoTrue returned at enrollment
     * @param at           the instant of the code
     * @return the code
     */
    static String totp(String base32Secret, Instant at) {
        try {
            Mac mac = Mac.getInstance("HmacSHA1");
            mac.init(new SecretKeySpec(base32Decode(base32Secret), "HmacSHA1"));
            byte[] hash = mac.doFinal(ByteBuffer.allocate(Long.BYTES).putLong(at.getEpochSecond() / 30).array());
            int offset = hash[hash.length - 1] & 0x0f;
            int binary = ByteBuffer.wrap(hash, offset, Integer.BYTES).getInt() & 0x7fffffff;
            return String.format("%06d", binary % 1_000_000);
        } catch (GeneralSecurityException e) {
            throw new IllegalStateException("Could not compute the TOTP code", e);
        }
    }

    private static byte[] base32Decode(String encoded) {
        String clean = encoded.replace("=", "").toUpperCase();
        ByteBuffer bytes = ByteBuffer.allocate(clean.length() * 5 / 8);
        int buffer = 0;
        int bits = 0;
        for (char c : clean.toCharArray()) {
            int value = BASE32.indexOf(c);
            if (value < 0) {
                throw new IllegalArgumentException("Not base32: " + c);
            }
            buffer = (buffer << 5) | value;
            bits += 5;
            if (bits >= 8) {
                bytes.put((byte) (buffer >> (bits - 8)));
                bits -= 8;
            }
        }
        return java.util.Arrays.copyOf(bytes.array(), bytes.position());
    }

    private String passwordBody(String email) {
        return json.writeValueAsString(Map.of("email", email, "password", PASSWORD));
    }

    private Session session(JsonNode reply) {
        return new Session(reply.get("access_token").asString(), reply.get("refresh_token").asString());
    }

    private HttpRequest.Builder post(String path, String body) {
        return HttpRequest.newBuilder(URI.create(baseUrl + path))
                .header("Content-Type", "application/json")
                .POST(HttpRequest.BodyPublishers.ofString(body));
    }

    private JsonNode send(HttpRequest.Builder request, int expectedStatus) {
        HttpResponse<String> response = exchange(request);
        if (response.statusCode() != expectedStatus) {
            throw new IllegalStateException("Supabase Auth answered " + response.statusCode() + " to " + response.uri() + ": " + response.body());
        }
        return json.readTree(response.body());
    }

    private HttpResponse<String> exchange(HttpRequest.Builder request) {
        try {
            return http.send(request.build(), HttpResponse.BodyHandlers.ofString());
        } catch (IOException e) {
            throw new IllegalStateException("Supabase Auth is not reachable", e);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new IllegalStateException("Interrupted while calling Supabase Auth", e);
        }
    }

    /**
     * Returns a new unique e-mail address of the test domain.
     *
     * @param prefix what the address starts with
     * @return the address
     */
    static String newEmail(String prefix) {
        return prefix + "-" + UUID.randomUUID().toString().substring(0, 8) + "@pos.test";
    }
}
