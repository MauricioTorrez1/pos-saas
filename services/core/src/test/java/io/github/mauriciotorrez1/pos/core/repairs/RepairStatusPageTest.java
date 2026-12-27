package io.github.mauriciotorrez1.pos.core.repairs;

import static org.assertj.core.api.Assertions.assertThat;

import io.github.mauriciotorrez1.pos.id.Uuid7;
import io.github.mauriciotorrez1.pos.security.SecuredApiTest;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Instant;
import java.time.LocalDate;
import java.time.temporal.ChronoUnit;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.ThreadLocalRandom;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import io.github.mauriciotorrez1.pos.core.identity.Role;
import org.springframework.http.HttpMethod;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.client.EntityExchangeResult;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ObjectNode;

/**
 * The public status page of a repair through the real HTTP layer without any session and a real PostgreSQL with
 * row-level security (F2-24, ADR 0137): the right folio and phone show the state and its dates and nothing personal, a
 * wrong folio and a wrong phone get the same answer, failed attempts lock a folio whether it exists or not, a folio two
 * businesses share is told apart by the phone, and a transaction without business sees only the folio it asked for.
 */
class RepairStatusPageTest extends SecuredApiTest {

    private static final String PHONE = "5512345678";
    private static final String NAME = "Juana Pérez";
    private static final String NOTE = "Cliente pide llamar antes";

    @Autowired
    private JsonMapper json;

    @Autowired
    private JdbcTemplate app;

    @Autowired
    private TransactionTemplate transaction;

    @Test
    void theRightFolioAndPhoneShowTheStateAndItsDatesAndNothingPersonal() {
        UUID tenant = seedTenant();
        String folio = newFolio();
        UUID order = seedOrder(tenant, folio, PHONE);
        seedChange(tenant, order, 1, "received", "diagnosing", null);
        seedChange(tenant, order, 2, "diagnosing", "quoted", 52_000L);

        EntityExchangeResult<String> answer = lookup(folio.toLowerCase().replace("-", " "), "55 1234-5678");

        assertThat(answer.getStatus().value()).isEqualTo(200);
        assertThat(answer.getResponseHeaders().getCacheControl()).contains("no-store");
        JsonNode body = json.readTree(answer.getResponseBody());
        assertThat(body.get("folio").asString()).isEqualTo(folio);
        assertThat(body.get("status").asString()).isEqualTo("quoted");
        assertThat(body.get("history")).hasSize(2);
        assertThat(body.get("history").get(1).get("status").asString()).isEqualTo("quoted");
        assertThat(Instant.parse(body.get("updatedAt").asString())).isAfter(Instant.parse(body.get("receivedAt").asString()));
        assertThat(body.get("warrantyUntil").isNull()).isTrue();
        assertThat(answer.getResponseBody())
                .doesNotContain(NAME, PHONE, "5678", "52000", "Taladro", "No enciende", NOTE, tenant.toString(), order.toString());
    }

    @Test
    void aPhoneWithItsCountryCodeIsTheSameNumberAndADeliveredRepairShowsItsWarranty() {
        UUID tenant = seedTenant();
        String folio = newFolio();
        UUID order = seedOrder(tenant, folio, "525512345678");
        seedChange(tenant, order, 1, "received", "diagnosing", null);
        seedChange(tenant, order, 2, "diagnosing", "quoted", 52_000L);
        seedChange(tenant, order, 3, "quoted", "in_repair", null);
        seedChange(tenant, order, 4, "in_repair", "ready", null);
        UUID delivered = seedChange(tenant, order, 5, "ready", "delivered", null);
        seedDelivery(tenant, order, delivered, LocalDate.of(2027, 1, 23));

        JsonNode body = json.readTree(lookup(folio, "+52 55 1234 5678").getResponseBody());

        assertThat(body.get("status").asString()).isEqualTo("delivered");
        assertThat(body.get("warrantyUntil").asString()).isEqualTo("2027-01-23");
    }

    @Test
    void aSignedInPersonOfAnotherBusinessSeesTheStateLikeAnyone() {
        UUID tenant = seedTenant();
        String folio = newFolio();
        seedOrder(tenant, folio, PHONE);
        Actor stranger = seedActor(seedTenant(), Role.CASHIER, true);

        Reply answer = call(stranger, HttpMethod.POST, "/public/repair-status/lookup", solvedBody(folio, PHONE).toString());

        assertThat(answer.status()).as(answer.body()).isEqualTo(200);
        assertThat(json.readTree(answer.body()).get("status").asString()).isEqualTo("received");
    }

    @Test
    void anOrderWithoutChangesIsReceived() {
        UUID tenant = seedTenant();
        String folio = newFolio();
        seedOrder(tenant, folio, PHONE);

        JsonNode body = json.readTree(lookup(folio, PHONE).getResponseBody());

        assertThat(body.get("status").asString()).isEqualTo("received");
        assertThat(body.get("history")).isEmpty();
        assertThat(body.get("updatedAt").asString()).isEqualTo(body.get("receivedAt").asString());
    }

    @Test
    void aWrongPhoneAnUnknownFolioAndAMalformedOneGetTheSameAnswer() {
        UUID tenant = seedTenant();
        String folio = newFolio();
        seedOrder(tenant, folio, PHONE);

        EntityExchangeResult<String> wrongPhone = lookup(folio, "5512345679");
        EntityExchangeResult<String> unknownFolio = lookup(newFolio(), PHONE);
        EntityExchangeResult<String> notAPhone = lookup(folio, "123");
        EntityExchangeResult<String> notAFolio = lookup("TLAP-1", PHONE);

        assertThat(wrongPhone.getStatus().value()).isEqualTo(404);
        assertThat(json.readTree(wrongPhone.getResponseBody()).get("code").asString()).isEqualTo("repair_not_found");
        for (EntityExchangeResult<String> other : List.of(unknownFolio, notAPhone, notAFolio)) {
            assertThat(other.getStatus()).isEqualTo(wrongPhone.getStatus());
            assertThat(other.getResponseBody()).isEqualTo(wrongPhone.getResponseBody());
        }
    }

    @Test
    void fiveFailuresLockAFolioThatExistsAndOneThatDoesNotAlike() {
        UUID tenant = seedTenant();
        String real = newFolio();
        String invented = newFolio();
        seedOrder(tenant, real, PHONE);

        for (int attempt = 0; attempt < 5; attempt++) {
            assertThat(lookup(real, "5500000000").getStatus().value()).isEqualTo(404);
            assertThat(lookup(invented, "5500000000").getStatus().value()).isEqualTo(404);
        }

        EntityExchangeResult<String> realLocked = lookup(real, PHONE);
        EntityExchangeResult<String> inventedLocked = lookup(invented, PHONE);
        assertThat(realLocked.getStatus().value()).as("even the right phone").isEqualTo(429);
        assertThat(inventedLocked.getStatus().value()).isEqualTo(429);
        assertThat(inventedLocked.getResponseBody()).isEqualTo(realLocked.getResponseBody());
        assertThat(json.readTree(realLocked.getResponseBody()).get("code").asString()).isEqualTo("too_many_attempts");
    }

    @Test
    void aFolioTwoBusinessesShareIsToldApartByThePhone() {
        UUID mine = seedTenant();
        UUID theirs = seedTenant();
        String folio = newFolio();
        seedOrder(mine, folio, PHONE);
        UUID other = seedOrder(theirs, folio, "3311112222");
        seedChange(theirs, other, 1, "received", "diagnosing", null);

        assertThat(json.readTree(lookup(folio, PHONE).getResponseBody()).get("status").asString()).isEqualTo("received");
        assertThat(json.readTree(lookup(folio, "3311112222").getResponseBody()).get("status").asString()).isEqualTo("diagnosing");
    }

    @Test
    void aFolioAndPhoneThatTwoBusinessesShareShowNeither() {
        String folio = newFolio();
        seedOrder(seedTenant(), folio, PHONE);
        seedOrder(seedTenant(), folio, PHONE);

        assertThat(lookup(folio, PHONE).getStatus().value()).isEqualTo(404);
    }

    @Test
    void aTransactionWithoutBusinessSeesOnlyTheOrdersOfTheFolioItAskedFor() {
        UUID tenant = seedTenant();
        String folio = newFolio();
        UUID order = seedOrder(tenant, folio, PHONE);
        seedOrder(tenant, newFolio(), PHONE);
        seedOrder(seedTenant(), newFolio(), PHONE);

        Long withoutFolio = transaction.execute(status -> app.queryForObject("SELECT count(*) FROM repair_order", Long.class));
        List<UUID> withFolio = transaction.execute(status -> {
            app.queryForObject("SELECT set_config('app.repair_lookup_folio', ?, true)", String.class, folio);
            return app.queryForList("SELECT id FROM repair_order", UUID.class);
        });
        Long changes = transaction.execute(status -> {
            app.queryForObject("SELECT set_config('app.repair_lookup_folio', ?, true)", String.class, folio);
            return app.queryForObject("SELECT count(*) FROM repair_status_change", Long.class);
        });

        assertThat(withoutFolio).isZero();
        assertThat(withFolio).containsExactly(order);
        assertThat(changes).as("the states are read only after pinning the business").isZero();
    }

    @Test
    void aLookupWithoutASolvedChallengeOrWithASpentOneIsRefused() {
        UUID tenant = seedTenant();
        String folio = newFolio();
        seedOrder(tenant, folio, PHONE);

        EntityExchangeResult<String> withoutSolution = post(body(folio, PHONE, challenge()));
        EntityExchangeResult<String> unsolved = post(body(folio, PHONE, challenge()).put("solution", "0"));
        ObjectNode solved = solvedBody(folio, PHONE);
        EntityExchangeResult<String> first = post(solved);
        EntityExchangeResult<String> again = post(solved);

        assertThat(withoutSolution.getStatus().value()).isEqualTo(400);
        assertThat(unsolved.getStatus().value()).isEqualTo(403);
        assertThat(first.getStatus().value()).isEqualTo(200);
        assertThat(again.getStatus().value()).isEqualTo(403);
        assertThat(json.readTree(again.getResponseBody()).get("code").asString()).isEqualTo("challenge_failed");
    }

    @Test
    void theFolioIsReadWithOrWithoutDashesAndThePhoneByItsLastTenDigits() {
        assertThat(RepairStatusLookup.normalizeFolio(" tlap-rc1-00001 ")).contains("TLAP-RC1-00001");
        assertThat(RepairStatusLookup.normalizeFolio("TLAPRC100001")).contains("TLAP-RC1-00001");
        assertThat(RepairStatusLookup.normalizeFolio("TLAP-XC1-00001")).isEmpty();
        assertThat(RepairStatusLookup.normalizeFolio("TLAPC10000001")).as("a card folio").isEmpty();
        assertThat(RepairStatusLookup.normalizeFolio(null)).isEmpty();
        assertThat(RepairStatusLookup.comparablePhone("+52 (55) 1234-5678").map(String::new)).contains(PHONE);
        assertThat(RepairStatusLookup.comparablePhone("123456789")).isEmpty();
        assertThat(RepairStatusLookup.comparablePhone("1234567890123456")).isEmpty();
    }

    // --- helpers ----------------------------------------------------------------------------------------------

    /** A folio no other test uses: the classes share one database, and other tests use {@code TLAP-RC1-00001}. */
    private static String newFolio() {
        String letters = "ABCDEFGHJKLMNPQRSTUVWXYZ";
        StringBuilder prefix = new StringBuilder();
        for (int i = 0; i < 4; i++) {
            prefix.append(letters.charAt(ThreadLocalRandom.current().nextInt(letters.length())));
        }
        return prefix + "-RC1-" + String.format("%05d", ThreadLocalRandom.current().nextInt(1, 100_000));
    }

    private UUID seedOrder(UUID tenant, String folio, String phone) {
        UUID order = Uuid7.next();
        admin.update("""
                INSERT INTO repair_order (tenant_id, id, op_id, register_id, folio, customer_name, customer_phone, device,
                                          reported_fault, estimate_cents, deposit_cents, received_by, received_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, 'Taladro Truper 1/2', 'No enciende', 45000, 0, ?, ?)""",
                tenant, order, Uuid7.next(), Uuid7.next(), folio, NAME, phone, Uuid7.next(),
                java.sql.Timestamp.from(Instant.now().minus(3, ChronoUnit.DAYS)));
        return order;
    }

    private UUID seedChange(UUID tenant, UUID order, int step, String from, String to, Long estimateCents) {
        UUID change = Uuid7.next();
        admin.update("""
                INSERT INTO repair_status_change (tenant_id, id, op_id, register_id, order_id, step, from_status, to_status,
                                                  estimate_cents, note, changed_by, changed_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                tenant, change, Uuid7.next(), Uuid7.next(), order, step, from, to, estimateCents, NOTE, Uuid7.next(),
                java.sql.Timestamp.from(Instant.now().minus(3, ChronoUnit.DAYS).plus(step, ChronoUnit.HOURS)));
        return change;
    }

    private void seedDelivery(UUID tenant, UUID order, UUID change, LocalDate warrantyUntil) {
        admin.update("""
                INSERT INTO repair_delivery (tenant_id, id, op_id, register_id, order_id, change_id, total_cents, deposit_cents,
                                             balance_cents, warranty_days, warranty_until, delivered_by, delivered_at)
                VALUES (?, ?, ?, ?, ?, ?, 0, 0, 0, 30, ?, ?, now())""",
                tenant, Uuid7.next(), Uuid7.next(), Uuid7.next(), order, change, java.sql.Date.valueOf(warrantyUntil), Uuid7.next());
    }

    private JsonNode challenge() {
        String body = client.get().uri("/public/repair-status/challenge").exchange()
                .expectStatus().isOk().expectBody(String.class).returnResult().getResponseBody();
        return json.readTree(body);
    }

    private ObjectNode body(String folio, String phone, JsonNode challenge) {
        return json.createObjectNode().put("folio", folio).put("phone", phone).put("challenge", challenge.get("challenge").asString());
    }

    private ObjectNode solvedBody(String folio, String phone) {
        JsonNode challenge = challenge();
        return body(folio, phone, challenge).put("solution", solve(challenge.get("challenge").asString(), challenge.get("bits").asInt()));
    }

    private EntityExchangeResult<String> lookup(String folio, String phone) {
        return post(solvedBody(folio, phone));
    }

    private EntityExchangeResult<String> post(ObjectNode body) {
        return client.post().uri("/public/repair-status/lookup").contentType(MediaType.APPLICATION_JSON).body(body.toString())
                .exchange().expectBody(String.class).returnResult();
    }

    /** Finds the nonce the browser would: {@code SHA-256(challenge:nonce)} must start with {@code bits} zero bits. */
    private static String solve(String challenge, int bits) {
        try {
            MessageDigest sha = MessageDigest.getInstance("SHA-256");
            for (long nonce = 0; ; nonce++) {
                byte[] hash = sha.digest((challenge + ":" + nonce).getBytes(StandardCharsets.UTF_8));
                if (leadingZeroBits(hash) >= bits) {
                    return Long.toString(nonce);
                }
            }
        } catch (NoSuchAlgorithmException unavailable) {
            throw new IllegalStateException(unavailable);
        }
    }

    private static int leadingZeroBits(byte[] hash) {
        int zeros = 0;
        for (byte value : hash) {
            if (value == 0) {
                zeros += 8;
                continue;
            }
            return zeros + Integer.numberOfLeadingZeros(value & 0xFF) - 24;
        }
        return zeros;
    }
}
