package io.github.mauriciotorrez1.pos.core.storefront;

import io.github.mauriciotorrez1.pos.id.Uuid7;
import io.github.mauriciotorrez1.pos.tenant.TenantContext;
import java.sql.Timestamp;
import java.time.Clock;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * Closes the web orders nobody paid in time and releases their stock (F3-04, ADR 0162). A lapsed reservation already
 * stops counting at its expiry, even before this runs; the sweep makes it final: the order reads {@code expired} and
 * each reservation gets its release. Running it twice, or on two instances at once, changes nothing more: the update
 * only takes orders still awaiting payment, and a reservation has at most one release.
 */
@Component
class WebOrderExpiry {

    /** The most businesses one round visits; the rest wait for the next round. */
    static final int MAX_TENANTS_PER_ROUND = 200;

    private static final Logger LOG = LoggerFactory.getLogger(WebOrderExpiry.class);

    private final JdbcTemplate jdbc;
    private final TransactionTemplate transaction;
    private final ApplicationEventPublisher events;
    private final Clock clock;

    WebOrderExpiry(JdbcTemplate jdbc, TransactionTemplate transaction, ApplicationEventPublisher events, Clock clock) {
        this.jdbc = jdbc;
        this.transaction = transaction;
        this.events = events;
        this.clock = clock;
    }

    /** One round: every business with an order due, one at a time; a failure in one never stops the others. */
    @Scheduled(fixedDelayString = "${storefront.orders.expire-every:1m}",
            initialDelayString = "${storefront.orders.expire-every:1m}")
    void sweep() {
        for (UUID tenant : dueTenants()) {
            try {
                TenantContext.runAs(tenant, () -> expireDue(clock.instant()));
            } catch (RuntimeException failure) {
                LOG.warn("Could not expire the web orders of a business: {}", failure.getClass().getName());
            }
        }
    }

    /** The businesses with an order due, seen through the scan policy of V61 with no business pinned. */
    List<UUID> dueTenants() {
        List<UUID> tenants = TenantContext.callWithout(() -> transaction.execute(status -> {
            jdbc.queryForObject("SELECT set_config('app.web_order_expiry_scan', 'on', true)", String.class);
            return jdbc.queryForList("SELECT DISTINCT tenant_id FROM web_order LIMIT ?", UUID.class,
                    MAX_TENANTS_PER_ROUND);
        }));
        return tenants == null ? List.of() : tenants;
    }

    /**
     * Expires the orders of the pinned business that waited for payment past their expiry.
     *
     * @param now the instant that decides which orders are due
     * @return the orders it expired
     */
    List<UUID> expireDue(Instant now) {
        UUID tenant = TenantContext.current().orElseThrow();
        List<UUID> expired = transaction.execute(status -> {
            Timestamp at = Timestamp.from(now);
            List<UUID> ids = jdbc.queryForList("""
                    UPDATE web_order SET status = 'expired', closed_at = ?
                     WHERE status = 'awaiting_payment' AND expires_at <= ?
                    RETURNING id
                    """, UUID.class, at, at);
            if (!ids.isEmpty()) {
                jdbc.update("""
                        INSERT INTO stock_reservation_release (reservation_id, reason, released_at)
                        SELECT r.id, 'expired', ? FROM stock_reservation r
                         WHERE r.order_id = ANY (CAST(string_to_array(?, ',') AS uuid[]))
                        ON CONFLICT DO NOTHING
                        """, at, String.join(",", ids.stream().map(UUID::toString).toList()));
                ids.forEach(id -> events.publishEvent(new WebOrderEvent.Expired(Uuid7.next(), tenant,
                        WebOrderEvent.SCHEMA_VERSION, id, now)));
            }
            return ids;
        });
        return expired == null ? List.of() : expired;
    }
}
