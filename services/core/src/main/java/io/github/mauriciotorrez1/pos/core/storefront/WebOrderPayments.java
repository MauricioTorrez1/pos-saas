package io.github.mauriciotorrez1.pos.core.storefront;

import io.github.mauriciotorrez1.pos.id.Uuid7;
import io.github.mauriciotorrez1.pos.tenant.TenantContext;
import java.sql.Timestamp;
import java.time.Clock;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * Where the result of a payment enters (ADR 0162): the webhook of the provider in F3-05 calls
 * {@link #confirmPaid} with the business pinned. A paid order keeps its reservations, so the stock stays held until
 * its sale (F3-06) takes it over and releases them as {@code fulfilled}.
 */
@Service
public class WebOrderPayments {

    /** What a confirmation did. */
    public enum Outcome {
        /** The order is now paid; {@link WebOrderEvent.Paid} was published. */
        PAID,
        /** It was already paid with that reference; nothing changed, so a repeated webhook is harmless. */
        ALREADY_PAID,
        /**
         * It expired or was cancelled, or its reservation lapsed before the payment arrived: the stock may be gone,
         * so the provider must refund it. Nothing changed.
         */
        LATE,
        /** The business has no such order, or the order belongs to another payment. */
        NOT_FOUND
    }

    private final JdbcTemplate jdbc;
    private final TransactionTemplate transaction;
    private final ApplicationEventPublisher events;
    private final Clock clock;

    WebOrderPayments(JdbcTemplate jdbc, TransactionTemplate transaction, ApplicationEventPublisher events, Clock clock) {
        this.jdbc = jdbc;
        this.transaction = transaction;
        this.events = events;
        this.clock = clock;
    }

    private record Current(String status, Instant expiresAt, String reference) {
    }

    /**
     * Marks an order paid. Call it with the business of the order pinned.
     *
     * @param orderId the order
     * @param paymentReference the provider's reference of the payment
     * @return what happened
     */
    public Outcome confirmPaid(UUID orderId, String paymentReference) {
        UUID tenant = TenantContext.current().orElseThrow(() -> new IllegalStateException("Pin the business first"));
        if (paymentReference == null || paymentReference.isBlank() || paymentReference.length() > 200) {
            return Outcome.NOT_FOUND;
        }
        Instant now = clock.instant();
        return transaction.execute(status -> {
            List<Current> rows = jdbc.query(
                    "SELECT status, expires_at, payment_reference FROM web_order WHERE id = ? FOR UPDATE",
                    (rs, row) -> new Current(rs.getString("status"), rs.getTimestamp("expires_at").toInstant(),
                            rs.getString("payment_reference")), orderId);
            if (rows.isEmpty()) {
                return Outcome.NOT_FOUND;
            }
            Current current = rows.getFirst();
            if (current.reference() != null && !current.reference().equals(paymentReference)) {
                return Outcome.NOT_FOUND;
            }
            if ("paid".equals(current.status())) {
                return Outcome.ALREADY_PAID;
            }
            if (!"awaiting_payment".equals(current.status()) || !current.expiresAt().isAfter(now)) {
                return Outcome.LATE;
            }
            jdbc.update("""
                    UPDATE web_order SET status = 'paid', paid_at = ?, payment_reference = coalesce(payment_reference, ?)
                     WHERE id = ?
                    """, Timestamp.from(now), paymentReference, orderId);
            events.publishEvent(new WebOrderEvent.Paid(Uuid7.next(), tenant, WebOrderEvent.SCHEMA_VERSION, orderId,
                    paymentReference, now));
            return Outcome.PAID;
        });
    }
}
