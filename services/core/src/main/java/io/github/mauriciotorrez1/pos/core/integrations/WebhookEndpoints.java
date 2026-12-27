package io.github.mauriciotorrez1.pos.core.integrations;

import io.github.mauriciotorrez1.pos.core.reporting.AuditEntry;
import io.github.mauriciotorrez1.pos.core.reporting.AuditLog;
import io.github.mauriciotorrez1.pos.id.Uuid7;
import java.net.URI;
import java.security.SecureRandom;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.Arrays;
import java.util.EnumSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.json.JsonMapper;

/**
 * Creates, changes and removes the webhook endpoints of a business, and reads their delivery log (F4-11, ADR 0154).
 * Only the owner manages them; every change is audited, and the signing secret is shown once and stored encrypted.
 */
@Service
public class WebhookEndpoints {

    /** The most endpoints a business may hold. */
    static final int MAX_ENDPOINTS = 10;
    /** The most lines of the delivery log one answer lists. */
    public static final int MAX_DELIVERIES = 100;

    private static final JsonMapper JSON = JsonMapper.builder().build();
    private static final String COLUMNS = """
            id, url, description, events, enabled, disabled_reason, consecutive_failures, created_at, updated_at
            """;

    private final JdbcTemplate jdbc;
    private final AuditLog auditLog;
    private final WebhookUrlPolicy policy;
    private final SecretCipher cipher;
    private final SecureRandom random = new SecureRandom();

    WebhookEndpoints(JdbcTemplate jdbc, AuditLog auditLog, WebhookUrlPolicy policy, SecretCipher cipher) {
        this.jdbc = jdbc;
        this.auditLog = auditLog;
        this.policy = policy;
        this.cipher = cipher;
    }

    /**
     * Registers an endpoint. The URL must be HTTPS and point at a public address. The id the panel chose is the
     * idempotency key: repeating the request with the same URL and events answers the same endpoint without its secret.
     *
     * @param actorId     the owner
     * @param id          a UUIDv7 chosen by the client
     * @param url         where the events go
     * @param description a note, or {@code null}
     * @param events      the ids of the events it receives
     * @return the endpoint, with its signing secret the first time
     * @throws InvalidIntegrationRequestException if a field breaks a rule, the URL is refused or there are too many
     * @throws IntegrationConflictException       if the id already names another endpoint
     */
    @Transactional
    public IssuedWebhook create(UUID actorId, UUID id, String url, String description, List<String> events) {
        Validation.requireUuidV7(id, "id");
        URI checked = policy.check(url);
        Set<String> subscribed = parseEvents(events);
        String note = description(description);
        Optional<WebhookView> existing = find(id);
        if (existing.isPresent()) {
            WebhookView endpoint = existing.get();
            if (!endpoint.url().equals(checked.toString()) || !Set.copyOf(endpoint.events()).equals(subscribed)) {
                throw new IntegrationConflictException("The id " + id + " already names another webhook");
            }
            return new IssuedWebhook(endpoint, null, true);
        }
        Integer count = jdbc.queryForObject("SELECT count(*) FROM webhook_endpoint WHERE deleted_at IS NULL", Integer.class);
        if (count != null && count >= MAX_ENDPOINTS) {
            throw new InvalidIntegrationRequestException("A business may hold at most " + MAX_ENDPOINTS + " webhooks");
        }
        String secret = WebhookSignature.newSecret(random);
        jdbc.update("""
                        INSERT INTO webhook_endpoint (id, url, description, events, secret_ciphertext, secret_key_version, created_by)
                        VALUES (?, ?, ?, ?::text[], ?, ?, ?)
                        """, id, checked.toString(), note, array(subscribed), cipher.encrypt(secret), cipher.version(), actorId);
        auditLog.record(new AuditEntry(actorId, "webhook.created", "webhook_endpoint", id, null, audit(checked.toString(), subscribed, true)));
        return new IssuedWebhook(find(id).orElseThrow(), secret, false);
    }

    /**
     * Lists the endpoints of the business that were not removed, the oldest first.
     *
     * @return the endpoints, never their secrets
     */
    @Transactional(readOnly = true)
    public List<WebhookView> list() {
        return jdbc.query("SELECT " + COLUMNS + " FROM webhook_endpoint WHERE deleted_at IS NULL ORDER BY created_at, id",
                WebhookEndpoints::view);
    }

    /**
     * Reads one endpoint.
     *
     * @param id the endpoint
     * @return the endpoint
     * @throws IntegrationNotFoundException if it is not of this business or was removed
     */
    @Transactional(readOnly = true)
    public WebhookView get(UUID id) {
        return find(id).orElseThrow(() -> new IntegrationNotFoundException("webhook", id));
    }

    /**
     * Changes an endpoint. Turning it on again clears the failures, so an endpoint the core turned off gets a fresh start.
     *
     * @param actorId     the owner
     * @param id          the endpoint
     * @param url         where the events go
     * @param description a note, or {@code null}
     * @param events      the ids of the events it receives
     * @param enabled     whether it receives events
     * @return the endpoint after the change
     * @throws IntegrationNotFoundException       if it is not of this business or was removed
     * @throws InvalidIntegrationRequestException if a field breaks a rule or the URL is refused
     */
    @Transactional
    public WebhookView update(UUID actorId, UUID id, String url, String description, List<String> events, boolean enabled) {
        WebhookView before = get(id);
        URI checked = policy.check(url);
        Set<String> subscribed = parseEvents(events);
        jdbc.update("""
                        UPDATE webhook_endpoint
                           SET url = ?, description = ?, events = ?::text[], enabled = ?,
                               disabled_reason = CASE WHEN ? THEN NULL ELSE disabled_reason END,
                               consecutive_failures = CASE WHEN ? AND NOT enabled THEN 0 ELSE consecutive_failures END,
                               updated_at = now()
                         WHERE id = ? AND deleted_at IS NULL
                        """, checked.toString(), description(description), array(subscribed), enabled, enabled, enabled, id);
        auditLog.record(new AuditEntry(actorId, "webhook.updated", "webhook_endpoint", id,
                audit(before.url(), new LinkedHashSet<>(before.events()), before.enabled()), audit(checked.toString(), subscribed, enabled)));
        return get(id);
    }

    /**
     * Removes an endpoint: it receives nothing more, and its pending deliveries are given up. Its log stays.
     *
     * @param actorId the owner
     * @param id      the endpoint
     * @throws IntegrationNotFoundException if it is not of this business or was already removed
     */
    @Transactional
    public void delete(UUID actorId, UUID id) {
        get(id);
        jdbc.update("UPDATE webhook_endpoint SET deleted_at = now(), enabled = false, disabled_reason = NULL, updated_at = now() WHERE id = ?", id);
        jdbc.update("""
                UPDATE webhook_delivery SET status = 'failed', next_attempt_at = NULL, last_error = 'endpoint_removed'
                 WHERE endpoint_id = ? AND status = 'pending'
                """, id);
        auditLog.record(new AuditEntry(actorId, "webhook.deleted", "webhook_endpoint", id, null, null));
    }

    /**
     * Replaces the signing secret. The old one stops working at once: the receiver must take the new one.
     *
     * @param actorId the owner
     * @param id      the endpoint
     * @return the endpoint with its new secret, shown only now
     * @throws IntegrationNotFoundException if it is not of this business or was removed
     */
    @Transactional
    public IssuedWebhook rotateSecret(UUID actorId, UUID id) {
        get(id);
        String secret = WebhookSignature.newSecret(random);
        jdbc.update("UPDATE webhook_endpoint SET secret_ciphertext = ?, secret_key_version = ?, updated_at = now() WHERE id = ?",
                cipher.encrypt(secret), cipher.version(), id);
        auditLog.record(new AuditEntry(actorId, "webhook.secret_rotated", "webhook_endpoint", id, null, null));
        return new IssuedWebhook(get(id), secret, false);
    }

    /**
     * Writes a test event for one endpoint, even a disabled one, so the owner can check the receiver. The caller sends
     * it right after, with {@link WebhookDispatcher#deliverNow}.
     *
     * @param actorId the owner
     * @param id      the endpoint
     * @return the id of the pending delivery
     * @throws IntegrationNotFoundException if it is not of this business or was removed
     */
    @Transactional
    public UUID enqueueTest(UUID actorId, UUID id) {
        get(id);
        UUID event = Uuid7.next();
        UUID delivery = Uuid7.next();
        jdbc.update("INSERT INTO webhook_event (id, type, data) VALUES (?, ?, ?::jsonb)", event, WebhookEventType.TEST,
                "{\"message\": \"This is a test event sent from the panel\"}");
        jdbc.update("INSERT INTO webhook_delivery (id, endpoint_id, event_id, next_attempt_at) VALUES (?, ?, ?, now())",
                delivery, id, event);
        auditLog.record(new AuditEntry(actorId, "webhook.test_sent", "webhook_endpoint", id, null, null));
        return delivery;
    }

    /**
     * Reads the delivery log of an endpoint, the newest first.
     *
     * @param id    the endpoint
     * @param limit how many, from 1 to {@link #MAX_DELIVERIES}
     * @return the deliveries
     * @throws IntegrationNotFoundException if it is not of this business
     */
    @Transactional(readOnly = true)
    public List<DeliveryView> deliveries(UUID id, int limit) {
        if (limit < 1 || limit > MAX_DELIVERIES) {
            throw new InvalidIntegrationRequestException("limit must be from 1 to " + MAX_DELIVERIES);
        }
        get(id);
        return jdbc.query(DELIVERIES + " WHERE d.endpoint_id = ? ORDER BY d.created_at DESC, d.id DESC LIMIT ?",
                WebhookEndpoints::delivery, id, limit);
    }

    /**
     * Reads one delivery.
     *
     * @param deliveryId the delivery
     * @return the delivery
     * @throws IntegrationNotFoundException if it is not of this business
     */
    @Transactional(readOnly = true)
    public DeliveryView delivery(UUID deliveryId) {
        return jdbc.query(DELIVERIES + " WHERE d.id = ?", WebhookEndpoints::delivery, deliveryId).stream().findFirst()
                .orElseThrow(() -> new IntegrationNotFoundException("delivery", deliveryId));
    }

    private static final String DELIVERIES = """
            SELECT d.id, d.event_id, e.type, d.status, d.attempts, d.last_status_code, d.last_error, d.last_attempt_at,
                   d.next_attempt_at, d.delivered_at, e.created_at
              FROM webhook_delivery d
              JOIN webhook_event e ON e.tenant_id = d.tenant_id AND e.id = d.event_id
            """;

    private Optional<WebhookView> find(UUID id) {
        return jdbc.query("SELECT " + COLUMNS + " FROM webhook_endpoint WHERE id = ? AND deleted_at IS NULL", WebhookEndpoints::view, id)
                .stream().findFirst();
    }

    private static Set<String> parseEvents(List<String> events) {
        if (events == null || events.isEmpty()) {
            throw new InvalidIntegrationRequestException("events must name at least one of sale.completed, stock.changed, product.updated");
        }
        Set<WebhookEventType> parsed = EnumSet.noneOf(WebhookEventType.class);
        for (String event : events) {
            parsed.add(WebhookEventType.fromId(event).orElseThrow(() -> new InvalidIntegrationRequestException(
                    "Unknown event " + event + "; use sale.completed, stock.changed or product.updated")));
        }
        Set<String> ids = new LinkedHashSet<>();
        parsed.forEach(type -> ids.add(type.id()));
        return ids;
    }

    private static String description(String description) {
        if (description == null || description.isBlank()) {
            return null;
        }
        String clean = description.strip();
        if (clean.length() > 200) {
            throw new InvalidIntegrationRequestException("description must have at most 200 characters");
        }
        return clean;
    }

    private static String array(Set<String> values) {
        return "{" + String.join(",", values) + "}";
    }

    private static String audit(String url, Set<String> events, boolean enabled) {
        // The host only: a path or query of the URL could carry a token of the receiver.
        return JSON.writeValueAsString(new EndpointAudit(URI.create(url).getHost(), List.copyOf(events), enabled));
    }

    private static WebhookView view(ResultSet rs, int row) throws SQLException {
        List<String> events = Arrays.stream((Object[]) rs.getArray("events").getArray()).map(String.class::cast).toList();
        return new WebhookView(rs.getObject("id", UUID.class), rs.getString("url"), rs.getString("description"), events,
                rs.getBoolean("enabled"), rs.getString("disabled_reason"), rs.getInt("consecutive_failures"),
                instant(rs.getTimestamp("created_at")), instant(rs.getTimestamp("updated_at")));
    }

    private static DeliveryView delivery(ResultSet rs, int row) throws SQLException {
        Object code = rs.getObject("last_status_code");
        return new DeliveryView(rs.getObject("id", UUID.class), rs.getObject("event_id", UUID.class), rs.getString("type"),
                rs.getString("status"), rs.getInt("attempts"), code == null ? null : ((Number) code).intValue(), rs.getString("last_error"),
                instant(rs.getTimestamp("last_attempt_at")), instant(rs.getTimestamp("next_attempt_at")),
                instant(rs.getTimestamp("delivered_at")), instant(rs.getTimestamp("created_at")));
    }

    private static Instant instant(Timestamp timestamp) {
        return timestamp == null ? null : timestamp.toInstant();
    }

    private record EndpointAudit(String host, List<String> events, boolean enabled) {
    }
}
