package io.github.mauriciotorrez1.pos.core.loyalty;

import io.github.mauriciotorrez1.pos.feed.ChangePublisher;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ObjectNode;

/**
 * The points ledger of the tradesmen club (ADR 0101). It only appends. A movement the core already has, or a second earn
 * or redeem of a sale or a second expire of a lot written by another register, is skipped, so the balance counts it once.
 * Each new movement is published to the registers.
 */
@Service
public class LoyaltyLedger {

    private final JdbcTemplate jdbc;
    private final ChangePublisher feed;
    private final JsonMapper json;

    LoyaltyLedger(JdbcTemplate jdbc, ChangePublisher feed, JsonMapper json) {
        this.jdbc = jdbc;
        this.feed = feed;
        this.json = json;
    }

    /**
     * A movement of points as a register wrote it.
     *
     * @param id               the id the register gave it
     * @param customerId       the member
     * @param kind             earn, reverse, redeem, restore or expire
     * @param points           positive for earn and restore, negative for the rest
     * @param occurredAt       when it happened
     * @param expiresAt        when the points of an earn or restore expire, or null
     * @param lotId            the lot an expire takes, or null
     * @param saleId           the sale it belongs to, or null
     * @param returnId         the return that caused it, or null
     * @param accountPaymentId the payment on account that earned it, or null
     * @param valueCents       what a point was worth in a redeem or restore, or null
     */
    record Entry(UUID id, UUID customerId, String kind, long points, Instant occurredAt, Instant expiresAt, UUID lotId,
                 UUID saleId, UUID returnId, UUID accountPaymentId, Long valueCents) {
    }

    /**
     * Stores a movement once and publishes it.
     *
     * @param entry the movement
     * @return whether it was new
     */
    @Transactional(propagation = Propagation.MANDATORY)
    boolean append(Entry entry) {
        int inserted = jdbc.update("""
                INSERT INTO loyalty_entry (id, customer_id, kind, points, occurred_at, expires_at, lot_id, sale_id, return_id,
                                           account_payment_id, value_cents)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT DO NOTHING
                """, entry.id(), entry.customerId(), entry.kind(), entry.points(), Timestamp.from(entry.occurredAt()),
                entry.expiresAt() == null ? null : Timestamp.from(entry.expiresAt()), entry.lotId(), entry.saleId(),
                entry.returnId(), entry.accountPaymentId(), entry.valueCents());
        if (inserted == 0) {
            return false;
        }
        feed.publish(ChangePublisher.LOYALTY_ENTRY, entry.id(), payloadOf(entry));
        return true;
    }

    /**
     * Reads the points a customer has: the sum of every movement. It may be negative after a return.
     *
     * @param customerId the customer
     * @return the balance, in points
     */
    public long balanceOf(UUID customerId) {
        Long balance = jdbc.queryForObject("SELECT coalesce(sum(points), 0) FROM loyalty_entry WHERE customer_id = ?", Long.class,
                customerId);
        return balance == null ? 0 : balance;
    }

    private ObjectNode payloadOf(Entry entry) {
        ObjectNode payload = json.createObjectNode();
        payload.put("customerId", entry.customerId().toString());
        payload.put("kind", entry.kind());
        payload.put("points", entry.points());
        payload.put("occurredAt", entry.occurredAt().toString());
        putNullable(payload, "expiresAt", entry.expiresAt());
        putNullable(payload, "lotId", entry.lotId());
        putNullable(payload, "saleId", entry.saleId());
        putNullable(payload, "returnId", entry.returnId());
        putNullable(payload, "accountPaymentId", entry.accountPaymentId());
        if (entry.valueCents() == null) {
            payload.putNull("valueCents");
        } else {
            payload.put("valueCents", entry.valueCents());
        }
        return payload;
    }

    private static void putNullable(ObjectNode payload, String field, Object value) {
        if (value == null) {
            payload.putNull(field);
        } else {
            payload.put(field, value.toString());
        }
    }
}
