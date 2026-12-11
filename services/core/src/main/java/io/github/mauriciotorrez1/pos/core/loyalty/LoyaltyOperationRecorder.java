package io.github.mauriciotorrez1.pos.core.loyalty;

import io.github.mauriciotorrez1.pos.ingest.OperationRecorder;
import io.github.mauriciotorrez1.pos.ingest.OperationRejectedException;
import io.github.mauriciotorrez1.pos.ingest.Payload;
import io.github.mauriciotorrez1.pos.ingest.RegisterOperation;
import java.time.Instant;
import java.util.Set;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;

/**
 * Stores the movements of points that a register wrote (F2-06, ADR 0099). The schema already checked the shape and the
 * sign of each kind; a movement of a customer the core does not know goes to quarantine, because the customer always
 * reaches the core first.
 */
@Component
class LoyaltyOperationRecorder implements OperationRecorder {

    static final String LOYALTY_ENTRY_RECORDED = "loyalty_entry.recorded";

    private final LoyaltyLedger ledger;
    private final JdbcTemplate jdbc;

    LoyaltyOperationRecorder(LoyaltyLedger ledger, JdbcTemplate jdbc) {
        this.ledger = ledger;
        this.jdbc = jdbc;
    }

    @Override
    public Set<String> types() {
        return Set.of(LOYALTY_ENTRY_RECORDED);
    }

    @Override
    @Transactional(propagation = Propagation.MANDATORY)
    public void record(RegisterOperation operation) {
        JsonNode payload = operation.payload();
        UUID customerId = Payload.uuid(payload, "customerId");
        Integer known = jdbc.queryForObject("SELECT count(*) FROM customer WHERE id = ?", Integer.class, customerId);
        if (known == null || known == 0) {
            throw new OperationRejectedException("The points are of a customer the core does not have");
        }
        ledger.append(new LoyaltyLedger.Entry(Payload.uuid(payload, "entryId"), customerId, Payload.text(payload, "kind"),
                Payload.number(payload, "points"), Payload.moment(payload, "occurredAt").toInstant(),
                nullableMoment(payload, "expiresAt"), Payload.nullableUuid(payload, "lotId"), Payload.nullableUuid(payload, "saleId"),
                Payload.nullableUuid(payload, "returnId"), Payload.nullableUuid(payload, "accountPaymentId"), nullableNumber(payload, "valueCents")));
    }

    private static Instant nullableMoment(JsonNode payload, String field) {
        return isNull(payload, field) ? null : Payload.moment(payload, field).toInstant();
    }

    private static Long nullableNumber(JsonNode payload, String field) {
        return isNull(payload, field) ? null : Payload.number(payload, field);
    }

    private static boolean isNull(JsonNode payload, String field) {
        JsonNode value = payload.get(field);
        return value == null || value.isNull();
    }
}
