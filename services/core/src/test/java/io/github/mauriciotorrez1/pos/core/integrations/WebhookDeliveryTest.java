package io.github.mauriciotorrez1.pos.core.integrations;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.jwt;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;

import com.sun.net.httpserver.HttpServer;
import io.github.mauriciotorrez1.pos.core.CoreApplication;
import io.github.mauriciotorrez1.pos.db.PostgresTestConfiguration;
import io.github.mauriciotorrez1.pos.id.Uuid7;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.TestInstance;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.context.annotation.Import;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.JwtRequestPostProcessor;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;

/**
 * The outgoing webhooks end to end (F4-11, ADR 0154): the database writes the event with the sale, the dispatcher signs
 * and posts it to a real local HTTP receiver, retries a failure with exponential backoff, gives up after the last
 * attempt, turns off an endpoint that keeps failing, and never mixes two businesses. Only this test lets the core
 * deliver to a local address ({@code webhooks.allow-local-targets}); the policy that forbids it in production is
 * tested by {@link WebhookUrlPolicyTest} and {@link IntegrationsApiTest}.
 */
@SpringBootTest(classes = CoreApplication.class, properties = {
        "webhooks.allow-local-targets=true",
        "webhooks.dispatch-every=1h",
        "webhooks.first-retry=2s",
        "webhooks.max-attempts=3",
        "webhooks.disable-after=5"})
@AutoConfigureMockMvc
@Import(PostgresTestConfiguration.class)
@TestInstance(TestInstance.Lifecycle.PER_CLASS)
class WebhookDeliveryTest {

    private static final Pattern SECRET = Pattern.compile("\"secret\":\"([^\"]+)\"");

    /** One request the receiver got. */
    private record Received(String path, Map<String, String> headers, String body) {
    }

    @Autowired
    private MockMvc mvc;

    @Autowired
    @Qualifier("adminJdbc")
    private JdbcTemplate admin;

    @Autowired
    private WebhookDispatcher dispatcher;

    private HttpServer receiver;
    private final List<Received> received = new CopyOnWriteArrayList<>();
    private final Map<String, Integer> statusByPath = new ConcurrentHashMap<>();
    private UUID tenant;

    @BeforeAll
    void startReceiver() throws IOException {
        receiver = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        receiver.createContext("/", exchange -> {
            String path = exchange.getRequestURI().getPath();
            Map<String, String> headers = new ConcurrentHashMap<>();
            exchange.getRequestHeaders().forEach((name, values) -> headers.put(name.toLowerCase(), values.getFirst()));
            received.add(new Received(path, headers, new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8)));
            int status = statusByPath.getOrDefault(path, 200);
            if (status == 302) {
                exchange.getResponseHeaders().add("Location", "http://169.254.169.254/latest/meta-data/");
            }
            exchange.sendResponseHeaders(status, -1);
            exchange.close();
        });
        receiver.start();
    }

    @AfterAll
    void stopReceiver() {
        receiver.stop(0);
    }

    @BeforeEach
    void seed() {
        tenant = newTenant();
    }

    @Test
    void aSaleReachesTheEndpointSignedSoTheReceiverCanVerifyIt() throws Exception {
        String path = "/hooks/" + tenant;
        MvcResult created = createWebhook(tenant, path, "sale.completed");
        String secret = secretOf(created);
        UUID sale = insertSale(tenant);

        dispatcher.dispatchDue();

        List<Received> got = receivedAt(path);
        assertThat(got).hasSize(1);
        Received delivery = got.getFirst();
        assertThat(delivery.body()).contains("\"type\":\"sale.completed\"", "\"saleId\": \"" + sale + "\"", "\"totalCents\": 11600");
        assertThat(delivery.body()).contains("\"id\":\"" + delivery.headers().get("pos-webhook-id") + "\"");
        assertThat(delivery.headers()).containsEntry("pos-webhook-event", "sale.completed").containsEntry("content-type", "application/json");
        assertThat(WebhookSignature.verify(secret, delivery.headers().get("pos-webhook-timestamp"), delivery.body(),
                delivery.headers().get("pos-webhook-signature"), Instant.now(), WebhookSignature.DEFAULT_TOLERANCE)).isTrue();
        assertThat(WebhookSignature.verify("whsec_wrong", delivery.headers().get("pos-webhook-timestamp"), delivery.body(),
                delivery.headers().get("pos-webhook-signature"), Instant.now(), WebhookSignature.DEFAULT_TOLERANCE)).isFalse();

        String log = body(mvc.perform(get("/webhooks/" + idOf(created) + "/deliveries").with(token(tenant))).andReturn());
        assertThat(log).contains("\"eventType\":\"sale.completed\"", "\"status\":\"succeeded\"", "\"attempts\":1", "\"lastStatusCode\":200");

        dispatcher.dispatchDue();
        assertThat(receivedAt(path)).as("a delivered event is not sent again").hasSize(1);
    }

    @Test
    void onlyTheSubscribedEventsOfTheBusinessAreDelivered() throws Exception {
        String stockPath = "/hooks/" + tenant + "/stock";
        createWebhook(tenant, stockPath, "stock.changed");
        UUID otherTenant = newTenant();
        String otherPath = "/hooks/" + otherTenant;
        createWebhook(otherTenant, otherPath, "sale.completed");

        insertSale(tenant);
        UUID product = Uuid7.next();
        admin.update("""
                INSERT INTO stock_receipt (tenant_id, id, op_id, product_id, source, quantity_milli, unit_cost_e6, occurred_at)
                VALUES (?, ?, ?, ?, 'purchase', 5000, 1000000, now())""", tenant, Uuid7.next(), Uuid7.next(), product);
        dispatcher.dispatchDue();

        assertThat(receivedAt(stockPath)).singleElement().satisfies(got ->
                assertThat(got.body()).contains("\"type\":\"stock.changed\"", "\"kind\": \"receipt\"", "\"productId\": \"" + product + "\""));
        assertThat(receivedAt(otherPath)).as("a sale of another business never reaches it").isEmpty();
        assertThat(admin.queryForObject("SELECT count(*) FROM webhook_delivery WHERE tenant_id = ?", Long.class, otherTenant)).isZero();
    }

    @Test
    void aFailedDeliveryIsRetriedWithExponentialBackoffAndThenGivenUp() throws Exception {
        String path = "/hooks/" + tenant + "/down";
        statusByPath.put(path, 500);
        createWebhook(tenant, path, "sale.completed");
        insertSale(tenant);

        dispatcher.dispatchDue();
        assertThat(waitSeconds()).isBetween(1.5, 3.0);
        assertThat(delivery()).containsEntry("status", "pending").containsEntry("attempts", 1).containsEntry("last_error", "http_500");

        makeDue();
        dispatcher.dispatchDue();
        assertThat(waitSeconds()).as("twice the first wait").isBetween(3.5, 5.0);
        assertThat(delivery()).containsEntry("attempts", 2);

        makeDue();
        dispatcher.dispatchDue();
        assertThat(delivery()).containsEntry("status", "failed").containsEntry("attempts", 3).containsEntry("next_attempt_at", null);
        assertThat(receivedAt(path)).hasSize(3).extracting(got -> got.headers().get("pos-webhook-id")).as("the same event every time")
                .containsOnly(receivedAt(path).getFirst().headers().get("pos-webhook-id"));

        makeDue();
        dispatcher.dispatchDue();
        assertThat(receivedAt(path)).as("given up").hasSize(3);
    }

    @Test
    void aRedirectIsNeverFollowed() throws Exception {
        String path = "/hooks/" + tenant + "/redirect";
        statusByPath.put(path, 302);
        createWebhook(tenant, path, "sale.completed");
        insertSale(tenant);

        dispatcher.dispatchDue();

        assertThat(delivery()).containsEntry("last_status_code", 302).containsEntry("status", "pending");
        assertThat(received).noneMatch(got -> got.path().contains("meta-data"));
    }

    @Test
    void anEndpointThatKeepsFailingIsTurnedOffAndTurningItOnClearsTheFailures() throws Exception {
        String path = "/hooks/" + tenant + "/broken";
        statusByPath.put(path, 503);
        MvcResult created = createWebhook(tenant, path, "sale.completed");
        UUID id = idOf(created);
        for (int sale = 0; sale < 5; sale++) {
            insertSale(tenant);
        }

        dispatcher.dispatchDue();

        assertThat(admin.queryForMap("SELECT enabled, disabled_reason, consecutive_failures FROM webhook_endpoint WHERE id = ?", id))
                .containsEntry("enabled", false).containsEntry("disabled_reason", "too_many_failures").containsEntry("consecutive_failures", 5);
        assertThat(admin.queryForObject("SELECT count(*) FROM audit_log WHERE entity_id = ? AND action = 'webhook.disabled' AND actor_id IS NULL",
                Long.class, id)).isEqualTo(1L);
        long before = admin.queryForObject("SELECT count(*) FROM webhook_delivery WHERE endpoint_id = ?", Long.class, id);
        insertSale(tenant);
        assertThat(admin.queryForObject("SELECT count(*) FROM webhook_delivery WHERE endpoint_id = ?", Long.class, id))
                .as("a disabled endpoint gets no new events").isEqualTo(before);

        MvcResult enabled = mvc.perform(put("/webhooks/" + id).with(token(tenant)).contentType(MediaType.APPLICATION_JSON)
                .content("{\"url\":\"" + url(path) + "\",\"events\":[\"sale.completed\"],\"enabled\":true}")).andReturn();
        assertThat(body(enabled)).contains("\"enabled\":true", "\"disabledReason\":null", "\"consecutiveFailures\":0");
    }

    @Test
    void theTestEventIsSentRightAwayAndAnsweredWithItsOutcome() throws Exception {
        String path = "/hooks/" + tenant + "/test";
        MvcResult created = createWebhook(tenant, path, "product.updated");
        String secret = secretOf(created);

        MvcResult test = mvc.perform(post("/webhooks/" + idOf(created) + "/test").with(token(tenant))).andReturn();

        assertThat(body(test)).contains("\"eventType\":\"webhook.test\"", "\"status\":\"succeeded\"", "\"lastStatusCode\":200");
        Received got = receivedAt(path).getFirst();
        assertThat(WebhookSignature.verify(secret, got.headers().get("pos-webhook-timestamp"), got.body(),
                got.headers().get("pos-webhook-signature"), Instant.now(), Duration.ofMinutes(5))).isTrue();
        assertThat(status(mvc.perform(post("/webhooks/" + idOf(created) + "/test").with(token(newTenant()))).andReturn()))
                .as("another business cannot test it").isEqualTo(404);
    }

    @Test
    void aRemovedEndpointGivesUpItsPendingDeliveries() throws Exception {
        String path = "/hooks/" + tenant + "/removed";
        MvcResult created = createWebhook(tenant, path, "sale.completed");
        insertSale(tenant);

        assertThat(status(mvc.perform(delete("/webhooks/" + idOf(created)).with(token(tenant))).andReturn())).isEqualTo(204);
        dispatcher.dispatchDue();

        assertThat(receivedAt(path)).isEmpty();
        assertThat(delivery()).containsEntry("status", "failed").containsEntry("last_error", "endpoint_removed");
    }

    // --- helpers ----------------------------------------------------------------------------------------------

    private UUID newTenant() {
        UUID business = Uuid7.next();
        admin.update("INSERT INTO tenant (id, name) VALUES (?, 'Negocio')", business);
        return business;
    }

    private UUID insertSale(UUID business) {
        UUID sale = Uuid7.next();
        admin.update("""
                INSERT INTO sale (tenant_id, id, op_id, register_id, folio, completed_at, subtotal_cents, tax_cents, total_cents)
                VALUES (?, ?, ?, ?, 7, now(), 10000, 1600, 11600)""", business, sale, Uuid7.next(), Uuid7.next());
        return sale;
    }

    private Map<String, Object> delivery() {
        return admin.queryForMap("""
                SELECT status, attempts, last_error, last_status_code, next_attempt_at FROM webhook_delivery
                 WHERE tenant_id = ? ORDER BY created_at DESC, id DESC LIMIT 1""", tenant);
    }

    private double waitSeconds() {
        return admin.queryForObject("""
                SELECT extract(epoch FROM next_attempt_at - last_attempt_at)::float8 FROM webhook_delivery
                 WHERE tenant_id = ? ORDER BY created_at DESC LIMIT 1""", Double.class, tenant);
    }

    private void makeDue() {
        admin.update("UPDATE webhook_delivery SET next_attempt_at = now() - interval '1 second' WHERE tenant_id = ? AND status = 'pending'", tenant);
    }

    private List<Received> receivedAt(String path) {
        return received.stream().filter(got -> got.path().equals(path)).toList();
    }

    private String url(String path) {
        return "http://127.0.0.1:" + receiver.getAddress().getPort() + path;
    }

    private MvcResult createWebhook(UUID business, String path, String event) throws Exception {
        MvcResult created = mvc.perform(post("/webhooks").with(token(business)).contentType(MediaType.APPLICATION_JSON)
                .content("{\"id\":\"" + Uuid7.next() + "\",\"url\":\"" + url(path) + "\",\"events\":[\"" + event + "\"]}")).andReturn();
        assertThat(status(created)).as(body(created)).isEqualTo(201);
        return created;
    }

    private static UUID idOf(MvcResult created) throws Exception {
        Matcher matcher = Pattern.compile("\"webhook\":\\{\"id\":\"([^\"]+)\"").matcher(body(created));
        assertThat(matcher.find()).isTrue();
        return UUID.fromString(matcher.group(1));
    }

    private static String secretOf(MvcResult result) throws Exception {
        Matcher matcher = SECRET.matcher(body(result));
        assertThat(matcher.find()).isTrue();
        return matcher.group(1);
    }

    private static String body(MvcResult result) throws Exception {
        return result.getResponse().getContentAsString(StandardCharsets.UTF_8);
    }

    private static int status(MvcResult result) {
        return result.getResponse().getStatus();
    }

    private JwtRequestPostProcessor token(UUID business) {
        String subject = "owner-" + business;
        admin.update("INSERT INTO app_user (id, tenant_id, display_name, role, idp_subject) VALUES (?, ?, 'Dueña', 'owner', ?) ON CONFLICT DO NOTHING",
                Uuid7.next(), business, subject);
        return jwt().jwt(token -> token.subject(subject).claim("tenant_id", business.toString()).claim("aal", "aal2"));
    }
}
