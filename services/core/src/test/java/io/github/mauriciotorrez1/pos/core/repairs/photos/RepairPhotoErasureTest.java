package io.github.mauriciotorrez1.pos.core.repairs.photos;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.jwt;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;

import com.sun.net.httpserver.HttpServer;
import io.github.mauriciotorrez1.pos.core.CoreApplication;
import io.github.mauriciotorrez1.pos.db.PostgresTestConfiguration;
import io.github.mauriciotorrez1.pos.id.Uuid7;
import io.github.mauriciotorrez1.pos.security.DeviceFixtures;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.sql.Timestamp;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CopyOnWriteArrayList;
import org.awaitility.Awaitility;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Import;
import org.springframework.dao.DataAccessException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.modulith.events.IncompleteEventPublications;
import org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.JwtRequestPostProcessor;
import org.springframework.test.context.DynamicPropertyRegistrar;
import org.springframework.test.web.servlet.MockMvc;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/**
 * Erasing a customer erases the photos of their repairs (ADR 0167), through the real API, a real PostgreSQL with row-level
 * security and a fake Supabase Storage: the orders of the customer get their append-only mark and audit entry, the files
 * leave the bucket in one call, nobody sees those photos any more, a late upload is refused for good, the orders of other
 * customers keep theirs, and a storage that fails leaves the event in the outbox until a retry removes the files.
 */
@SpringBootTest(classes = CoreApplication.class)
@AutoConfigureMockMvc
@Import({PostgresTestConfiguration.class, RepairPhotoErasureTest.Wiring.class})
class RepairPhotoErasureTest {

    private static final JsonMapper JSON = JsonMapper.builder().build();
    private static final String TAKEN_BY = "0193a5c0-0000-7000-8000-000000000041";
    private static final FakeStorage STORAGE = FakeStorage.start();

    @Autowired
    private MockMvc mvc;

    @Autowired
    @Qualifier("adminJdbc")
    private JdbcTemplate admin;

    @Autowired
    private IncompleteEventPublications incomplete;

    private final UUID tenant = Uuid7.next();
    private final UUID register = Uuid7.next();
    private String device;

    @BeforeEach
    void seed() {
        STORAGE.reset();
        admin.update("INSERT INTO tenant (id, name) VALUES (?, 'Test business')", tenant);
        device = DeviceFixtures.enroll(admin, tenant, register);
    }

    @AfterAll
    static void stopStorage() {
        STORAGE.server.stop(0);
    }

    @Test
    void erasingACustomerRemovesThePhotosOfTheirOrdersAndKeepsTheOthers() throws Exception {
        Customer ana = createCustomer("Ana López", "5512345678");
        UUID first = seedOrder(ana.id(), "TLAP-RC1-00001");
        UUID second = seedOrder(ana.id(), "TLAP-RC1-00002");
        UUID other = seedOrder(null, "TLAP-RC1-00003");
        UUID photoA = upload(first);
        UUID photoB = upload(second);
        UUID photoOther = upload(other);

        erase(ana);

        Awaitility.await().atMost(Duration.ofSeconds(20)).untilAsserted(() -> assertThat(STORAGE.deleted).hasSize(1));
        assertThat(STORAGE.deleted.getFirst()).contains(tenant + "/" + first + "/" + photoA + ".jpg")
                .contains(tenant + "/" + second + "/" + photoB + ".jpg").doesNotContain(photoOther.toString());
        assertThat(admin.queryForList("SELECT order_id FROM repair_photo_erasure WHERE tenant_id = ? ORDER BY order_id", UUID.class, tenant))
                .containsExactly(first, second);
        assertThat(admin.queryForList("SELECT new_value::text FROM audit_log WHERE tenant_id = ? AND action = 'repair.photos.erased'",
                String.class, tenant)).hasSize(2).allSatisfy(value -> assertThat(value).contains("\"photos\": 1"));

        JsonNode erased = photos(first);
        assertThat(erased.path("photos")).isEmpty();
        assertThat(erased.path("erasedAt").isNull()).isFalse();
        assertThat(photos(other).path("photos")).hasSize(1);
    }

    @Test
    void aPhotoThatArrivesAfterTheErasureIsRefusedForGood() throws Exception {
        Customer ana = createCustomer("Ana López", "5512345678");
        UUID order = seedOrder(ana.id(), "TLAP-RC1-00001");
        erase(ana);
        Awaitility.await().atMost(Duration.ofSeconds(20)).untilAsserted(() ->
                assertThat(admin.queryForObject("SELECT count(*) FROM repair_photo_erasure WHERE order_id = ?", Integer.class, order)).isOne());

        MockHttpServletResponse late = uploadResponse(order, Uuid7.next());

        assertThat(late.getStatus()).isEqualTo(409);
        assertThat(JSON.readTree(late.getContentAsString()).path("code").asString()).isEqualTo("photos_erased");
        assertThat(admin.queryForObject("SELECT count(*) FROM repair_photo WHERE order_id = ?", Integer.class, order)).isZero();
    }

    @Test
    void aStorageThatFailsKeepsTheEventPendingUntilARetryRemovesTheFiles() throws Exception {
        Customer ana = createCustomer("Ana López", "5512345678");
        UUID order = seedOrder(ana.id(), "TLAP-RC1-00001");
        UUID photo = upload(order);
        STORAGE.deleteStatus = 503;

        erase(ana);

        Awaitility.await().atMost(Duration.ofSeconds(20)).untilAsserted(() -> assertThat(STORAGE.deleteAttempts).hasSizeGreaterThanOrEqualTo(1));
        // The photos are hidden at once, even while their files wait to leave the bucket.
        assertThat(photos(order).path("photos")).isEmpty();
        assertThat(STORAGE.deleted).isEmpty();

        STORAGE.deleteStatus = 200;
        Awaitility.await().atMost(Duration.ofSeconds(30)).pollInterval(Duration.ofMillis(300)).untilAsserted(() -> {
            incomplete.resubmitIncompletePublicationsOlderThan(Duration.ZERO);
            assertThat(STORAGE.deleted).hasSize(1);
        });
        assertThat(STORAGE.deleted.getFirst()).contains(photo.toString());
        // The retry found the mark already there: one row and one audit entry, never two.
        assertThat(admin.queryForObject("SELECT count(*) FROM repair_photo_erasure WHERE order_id = ?", Integer.class, order)).isOne();
        assertThat(admin.queryForObject("SELECT count(*) FROM audit_log WHERE entity_id = ? AND action = 'repair.photos.erased'",
                Integer.class, order)).isOne();
    }

    @Test
    void theMarkOfAnErasureOnlyGrows() throws Exception {
        Customer ana = createCustomer("Ana López", "5512345678");
        UUID order = seedOrder(ana.id(), "TLAP-RC1-00001");
        erase(ana);
        Awaitility.await().atMost(Duration.ofSeconds(20)).untilAsserted(() ->
                assertThat(admin.queryForObject("SELECT count(*) FROM repair_photo_erasure WHERE order_id = ?", Integer.class, order)).isOne());

        assertThatThrownBy(() -> admin.update("DELETE FROM repair_photo_erasure WHERE order_id = ?", order))
                .isInstanceOf(DataAccessException.class);
        assertThatThrownBy(() -> admin.update("UPDATE repair_photo_erasure SET photo_count = 9 WHERE order_id = ?", order))
                .isInstanceOf(DataAccessException.class);
    }

    private record Customer(UUID id, long revision) {
    }

    private Customer createCustomer(String name, String phone) throws Exception {
        MockHttpServletResponse created = mvc.perform(post("/customers").header("Idempotency-Key", UUID.randomUUID().toString())
                        .contentType("application/json")
                        .content("{\"name\":\"" + name + "\",\"phone\":\"" + phone + "\",\"privacyAccepted\":true}")
                        .with(token("owner")))
                .andReturn().getResponse();
        assertThat(created.getStatus()).as(created.getContentAsString()).isEqualTo(201);
        JsonNode body = JSON.readTree(created.getContentAsString());
        return new Customer(UUID.fromString(body.path("id").asString()), body.path("revision").asLong());
    }

    private void erase(Customer customer) throws Exception {
        MockHttpServletResponse erased = mvc.perform(post("/customers/" + customer.id() + "/erase").contentType("application/json")
                .content("{\"expectedRevision\":" + customer.revision() + "}").with(token("owner"))).andReturn().getResponse();
        assertThat(erased.getStatus()).as(erased.getContentAsString()).isEqualTo(200);
    }

    private UUID upload(UUID order) throws Exception {
        UUID photo = Uuid7.next();
        assertThat(uploadResponse(order, photo).getStatus()).isEqualTo(201);
        return photo;
    }

    private MockHttpServletResponse uploadResponse(UUID order, UUID photo) throws Exception {
        return mvc.perform(put("/repairs/" + order + "/photos/" + photo)
                        .queryParam("takenAt", "2026-12-27T10:00:00-06:00").queryParam("takenBy", TAKEN_BY)
                        .contentType("image/jpeg").content(PhotoSamples.jpeg(false)).with(DeviceFixtures.device(device)))
                .andReturn().getResponse();
    }

    private JsonNode photos(UUID order) throws Exception {
        MockHttpServletResponse listed = mvc.perform(get("/repairs/" + order + "/photos").with(token("owner"))).andReturn().getResponse();
        assertThat(listed.getStatus()).isEqualTo(200);
        return JSON.readTree(listed.getContentAsString());
    }

    private UUID seedOrder(UUID customerId, String folio) {
        UUID id = Uuid7.next();
        admin.update("""
                INSERT INTO repair_order (tenant_id, id, op_id, register_id, folio, customer_id, customer_name, customer_phone, device,
                    reported_fault, deposit_cents, received_by, received_at)
                VALUES (?, ?, ?, ?, ?, ?, 'Ana López', '5512345678', 'Taladro', 'No enciende', 0, ?, ?)
                """, tenant, id, Uuid7.next(), register, folio, customerId, UUID.fromString(TAKEN_BY), Timestamp.from(Instant.now()));
        return id;
    }

    private JwtRequestPostProcessor token(String role) {
        String subject = role + "-" + tenant;
        admin.update("INSERT INTO app_user (id, tenant_id, display_name, role, idp_subject) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING",
                Uuid7.next(), tenant, role, role, subject);
        return jwt().jwt(token -> token.subject(subject).claim("tenant_id", tenant.toString()).claim("aal", "aal2"));
    }

    /** A fake Supabase Storage: it keeps nothing, accepts uploads and signatures, and records every bulk removal. */
    static final class FakeStorage {

        final HttpServer server;
        final List<String> deleted = new CopyOnWriteArrayList<>();
        final List<String> deleteAttempts = new CopyOnWriteArrayList<>();
        volatile int deleteStatus = 200;

        private FakeStorage(HttpServer server) {
            this.server = server;
        }

        static FakeStorage start() {
            try {
                HttpServer server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
                FakeStorage fake = new FakeStorage(server);
                server.createContext("/", exchange -> {
                    String body = new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8);
                    String path = exchange.getRequestURI().getPath();
                    int status = 200;
                    String answer = "{}";
                    if (exchange.getRequestMethod().equals("DELETE")) {
                        fake.deleteAttempts.add(body);
                        status = fake.deleteStatus;
                        if (status == 200) {
                            fake.deleted.add(body);
                            answer = "[]";
                        }
                    } else if (path.startsWith("/storage/v1/object/sign/")) {
                        answer = "{\"signedURL\":\"/object/sign/x?token=abc\"}";
                    }
                    byte[] bytes = answer.getBytes(StandardCharsets.UTF_8);
                    exchange.getResponseHeaders().add("Content-Type", "application/json");
                    exchange.sendResponseHeaders(status, bytes.length);
                    exchange.getResponseBody().write(bytes);
                    exchange.close();
                });
                server.start();
                return fake;
            } catch (IOException failure) {
                throw new UncheckedIOException(failure);
            }
        }

        void reset() {
            deleted.clear();
            deleteAttempts.clear();
            deleteStatus = 200;
        }

        String url() {
            return "http://127.0.0.1:" + server.getAddress().getPort();
        }
    }

    /** Points the photos at the fake storage, with a pool wide enough for the listener threads. */
    @TestConfiguration(proxyBeanMethods = false)
    static class Wiring {

        @Bean
        DynamicPropertyRegistrar fakeStorage() {
            return registry -> {
                registry.add("spring.datasource.hikari.maximum-pool-size", () -> 12);
                registry.add("core.repairs.photos.storage", () -> "supabase");
                registry.add("core.repairs.photos.url", STORAGE::url);
                registry.add("core.repairs.photos.secret-key", () -> "sb_secret_test_only");
            };
        }
    }
}
