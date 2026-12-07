package io.github.mauriciotorrez1.pos.core.receivables;

import io.github.mauriciotorrez1.pos.ingest.OperationRecorder;
import io.github.mauriciotorrez1.pos.ingest.OperationRejectedException;
import io.github.mauriciotorrez1.pos.ingest.Payload;
import io.github.mauriciotorrez1.pos.ingest.RegisterOperation;
import java.util.Set;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;

/**
 * Stores the payments on account that a register collected (F2-10, ADR 0091). The schema already checked the shape; a
 * payment for a customer the core does not know goes to quarantine, because the customer always reaches the core first.
 */
@Component
class AccountOperationRecorder implements OperationRecorder {

    static final String ACCOUNT_PAYMENT_RECORDED = "account_payment.recorded";

    private final AccountLedger ledger;
    private final JdbcTemplate jdbc;

    AccountOperationRecorder(AccountLedger ledger, JdbcTemplate jdbc) {
        this.ledger = ledger;
        this.jdbc = jdbc;
    }

    @Override
    public Set<String> types() {
        return Set.of(ACCOUNT_PAYMENT_RECORDED);
    }

    @Override
    @Transactional(propagation = Propagation.MANDATORY)
    public void record(RegisterOperation operation) {
        JsonNode payload = operation.payload();
        UUID customerId = Payload.uuid(payload, "customerId");
        Integer known = jdbc.queryForObject("SELECT count(*) FROM customer WHERE id = ?", Integer.class, customerId);
        if (known == null || known == 0) {
            throw new OperationRejectedException("The payment is for a customer the core does not have");
        }
        ledger.recordPayment(new AccountLedger.Payment(Payload.uuid(payload, "paymentId"), customerId,
                Payload.uuid(payload, "cashSessionId"), Payload.text(payload, "method"), Payload.number(payload, "amountCents"),
                Payload.nullableText(payload, "reference"), Payload.uuid(payload, "recordedBy"),
                Payload.moment(payload, "recordedAt").toInstant()));
    }
}
