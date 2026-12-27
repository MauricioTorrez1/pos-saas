package io.github.mauriciotorrez1.pos.core.integrations;

import io.github.mauriciotorrez1.pos.core.reporting.AuditEntry;
import io.github.mauriciotorrez1.pos.core.reporting.AuditLog;
import io.github.mauriciotorrez1.pos.tenant.TenantContext;
import java.net.URI;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * Sends the pending deliveries of the webhooks (F4-11, ADR 0154). Each round finds the businesses with deliveries due,
 * and for each one claims a batch, signs every delivery and posts it. A claim pushes the next attempt ahead as a lease,
 * so a core that dies while sending leaves the delivery to be tried again, and two instances never send the same one at
 * the same time. A failure waits twice as long as the previous one (exponential backoff) until the attempts run out; too
 * many failures in a row turn the endpoint off. Receivers deduplicate with {@code Pos-Webhook-Id}, because a delivery
 * may arrive more than once (at-least-once).
 */
@Component
public class WebhookDispatcher {

    /** The header with the id of the event, the same in every attempt and every endpoint. */
    public static final String EVENT_ID_HEADER = "Pos-Webhook-Id";
    /** The header with the type of the event. */
    public static final String EVENT_TYPE_HEADER = "Pos-Webhook-Event";

    private static final Logger LOG = LoggerFactory.getLogger(WebhookDispatcher.class);
    private static final int MAX_TENANTS_PER_ROUND = 100;

    private final JdbcTemplate jdbc;
    private final TransactionTemplate transaction;
    private final AuditLog auditLog;
    private final SecretCipher cipher;
    private final WebhookTransport transport;
    private final WebhookUrlPolicy policy;
    private final WebhookProperties properties;
    private final Clock clock;

    WebhookDispatcher(JdbcTemplate jdbc, TransactionTemplate transaction, AuditLog auditLog, SecretCipher cipher,
                      WebhookTransport transport, WebhookUrlPolicy policy, WebhookProperties properties, Clock clock) {
        this.jdbc = jdbc;
        this.transaction = transaction;
        this.auditLog = auditLog;
        this.cipher = cipher;
        this.transport = transport;
        this.policy = policy;
        this.properties = properties;
        this.clock = clock;
    }

    /** One round: every business with deliveries due, one at a time; a failure in one never stops the others. */
    @Scheduled(fixedDelayString = "${webhooks.dispatch-every:15s}", initialDelayString = "${webhooks.dispatch-every:15s}")
    public void dispatchDue() {
        for (UUID tenant : dueTenants()) {
            try {
                TenantContext.runAs(tenant, this::dispatchCurrentTenant);
            } catch (RuntimeException failure) {
                LOG.warn("Could not send the webhooks of a business: {}", failure.getClass().getName());
            }
        }
    }

    /**
     * Sends one pending delivery right away, such as the test event of the panel. Call it inside the business.
     *
     * @param deliveryId the delivery
     */
    public void deliverNow(UUID deliveryId) {
        List<UUID> claimed = transaction.execute(status -> jdbc.queryForList("""
                UPDATE webhook_delivery SET next_attempt_at = now() + make_interval(secs => ?::double precision)
                 WHERE id = ? AND status = 'pending'
                RETURNING id
                """, UUID.class, lease().toSeconds(), deliveryId));
        if (claimed != null) {
            claimed.forEach(this::attempt);
        }
    }

    /** The businesses with a delivery due, seen through the scan policy of V54 with no business pinned. */
    List<UUID> dueTenants() {
        List<UUID> tenants = TenantContext.current().isPresent()
                ? List.of(TenantContext.current().get())
                : transaction.execute(status -> {
                    jdbc.queryForObject("SELECT set_config('app.webhook_dispatch_scan', 'on', true)", String.class);
                    return jdbc.queryForList("""
                            SELECT DISTINCT tenant_id FROM webhook_delivery
                             WHERE status = 'pending' AND next_attempt_at <= now() LIMIT ?
                            """, UUID.class, MAX_TENANTS_PER_ROUND);
                });
        return tenants == null ? List.of() : tenants;
    }

    private void dispatchCurrentTenant() {
        List<UUID> claimed = transaction.execute(status -> jdbc.queryForList("""
                UPDATE webhook_delivery SET next_attempt_at = now() + make_interval(secs => ?::double precision)
                 WHERE id IN (SELECT id FROM webhook_delivery
                               WHERE status = 'pending' AND next_attempt_at <= now()
                               ORDER BY next_attempt_at, id
                               LIMIT ? FOR UPDATE SKIP LOCKED)
                RETURNING id
                """, UUID.class, lease().toSeconds(), properties.batch()));
        if (claimed != null) {
            claimed.forEach(this::attempt);
        }
    }

    private record Pending(UUID deliveryId, UUID endpointId, String url, boolean enabled, boolean deleted, byte[] secret,
                           String keyVersion, UUID eventId, String type, String data, Instant createdAt, int attempts) {
    }

    private void attempt(UUID deliveryId) {
        Optional<Pending> found = load(deliveryId);
        if (found.isEmpty()) {
            return;
        }
        Pending pending = found.get();
        boolean test = WebhookEventType.TEST.equals(pending.type());
        if (pending.deleted() || (!pending.enabled() && !test)) {
            giveUp(pending, pending.deleted() ? "endpoint_removed" : "endpoint_disabled");
            return;
        }
        WebhookTransport.Outcome outcome;
        try {
            outcome = send(pending);
        } catch (RuntimeException failure) {
            outcome = new WebhookTransport.Outcome(null, "signing_failed");
            LOG.warn("Could not sign a webhook delivery: {}", failure.getClass().getName());
        }
        record(pending, outcome);
    }

    private WebhookTransport.Outcome send(Pending pending) {
        URI url;
        try {
            url = policy.parse(pending.url());
        } catch (InvalidIntegrationRequestException refused) {
            return new WebhookTransport.Outcome(null, WebhookUrlPolicy.BLOCKED);
        }
        String secret = cipher.decrypt(pending.secret(), pending.keyVersion());
        String body = "{\"id\":\"" + pending.eventId() + "\",\"type\":\"" + pending.type() + "\",\"createdAt\":\""
                + pending.createdAt() + "\",\"data\":" + pending.data() + "}";
        long timestamp = clock.instant().getEpochSecond();
        Map<String, String> headers = new LinkedHashMap<>();
        headers.put("Content-Type", "application/json");
        headers.put("User-Agent", "pos-saas-webhooks/1");
        headers.put(EVENT_ID_HEADER, pending.eventId().toString());
        headers.put(EVENT_TYPE_HEADER, pending.type());
        headers.put(WebhookSignature.TIMESTAMP_HEADER, Long.toString(timestamp));
        headers.put(WebhookSignature.SIGNATURE_HEADER, WebhookSignature.sign(secret, timestamp, body));
        return transport.post(url, headers, body);
    }

    private Optional<Pending> load(UUID deliveryId) {
        return transaction.execute(status -> jdbc.query("""
                        SELECT d.id, d.endpoint_id, w.url, w.enabled, w.deleted_at IS NOT NULL AS deleted, w.secret_ciphertext,
                               w.secret_key_version, e.id AS event_id, e.type, e.data::text AS data, e.created_at, d.attempts
                          FROM webhook_delivery d
                          JOIN webhook_endpoint w ON w.tenant_id = d.tenant_id AND w.id = d.endpoint_id
                          JOIN webhook_event e ON e.tenant_id = d.tenant_id AND e.id = d.event_id
                         WHERE d.id = ? AND d.status = 'pending'
                        """, (rs, row) -> new Pending(rs.getObject("id", UUID.class), rs.getObject("endpoint_id", UUID.class),
                        rs.getString("url"), rs.getBoolean("enabled"), rs.getBoolean("deleted"), rs.getBytes("secret_ciphertext"),
                        rs.getString("secret_key_version"), rs.getObject("event_id", UUID.class), rs.getString("type"),
                        rs.getString("data"), rs.getTimestamp("created_at").toInstant(), rs.getInt("attempts")),
                deliveryId).stream().findFirst());
    }

    private void giveUp(Pending pending, String reason) {
        transaction.executeWithoutResult(status -> jdbc.update("""
                UPDATE webhook_delivery SET status = 'failed', next_attempt_at = NULL, last_error = ? WHERE id = ? AND status = 'pending'
                """, reason, pending.deliveryId()));
    }

    private void record(Pending pending, WebhookTransport.Outcome outcome) {
        int attempts = pending.attempts() + 1;
        transaction.executeWithoutResult(status -> {
            if (outcome.succeeded()) {
                jdbc.update("""
                        UPDATE webhook_delivery SET status = 'succeeded', attempts = ?, last_attempt_at = now(), last_status_code = ?,
                               last_error = NULL, delivered_at = now(), next_attempt_at = NULL
                         WHERE id = ?
                        """, attempts, outcome.statusCode(), pending.deliveryId());
                jdbc.update("UPDATE webhook_endpoint SET consecutive_failures = 0 WHERE id = ? AND consecutive_failures > 0",
                        pending.endpointId());
                return;
            }
            boolean exhausted = attempts >= properties.maxAttempts();
            jdbc.update("""
                            UPDATE webhook_delivery SET status = ?, attempts = ?, last_attempt_at = now(), last_status_code = ?,
                                   last_error = ?, next_attempt_at = CASE WHEN ? THEN NULL ELSE now() + make_interval(secs => ?::double precision) END
                             WHERE id = ?
                            """, exhausted ? "failed" : "pending", attempts, outcome.statusCode(),
                    outcome.error() == null ? "http_" + outcome.statusCode() : outcome.error(),
                    exhausted, properties.backoffAfter(attempts).toSeconds(), pending.deliveryId());
            Integer failures = jdbc.queryForObject("""
                    UPDATE webhook_endpoint SET consecutive_failures = consecutive_failures + 1 WHERE id = ?
                    RETURNING consecutive_failures
                    """, Integer.class, pending.endpointId());
            if (failures != null && failures >= properties.disableAfter()) {
                int disabled = jdbc.update("""
                        UPDATE webhook_endpoint SET enabled = false, disabled_reason = 'too_many_failures', updated_at = now()
                         WHERE id = ? AND enabled
                        """, pending.endpointId());
                if (disabled > 0) {
                    auditLog.record(new AuditEntry(null, "webhook.disabled", "webhook_endpoint", pending.endpointId(), null,
                            "{\"reason\": \"too_many_failures\", \"consecutive_failures\": " + failures + "}"));
                }
            }
        });
    }

    private Duration lease() {
        return properties.connectTimeout().plus(properties.requestTimeout()).plusSeconds(60);
    }

}
