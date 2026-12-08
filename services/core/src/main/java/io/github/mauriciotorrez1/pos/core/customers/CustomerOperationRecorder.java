package io.github.mauriciotorrez1.pos.core.customers;

import io.github.mauriciotorrez1.pos.ingest.OperationRecorder;
import io.github.mauriciotorrez1.pos.ingest.OperationRejectedException;
import io.github.mauriciotorrez1.pos.ingest.Payload;
import io.github.mauriciotorrez1.pos.ingest.RegisterOperation;
import java.util.Set;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;

/**
 * Stores the customers that a register creates or changes without internet (F2-04, ADR 0092). The shared schema already
 * checked the shape; a customer that breaks a rule of the core goes to quarantine instead of being half stored.
 */
@Component
class CustomerOperationRecorder implements OperationRecorder {

    static final String CUSTOMER_UPSERTED = "customer.upserted";

    private final CustomerDirectory directory;

    CustomerOperationRecorder(CustomerDirectory directory) {
        this.directory = directory;
    }

    @Override
    public Set<String> types() {
        return Set.of(CUSTOMER_UPSERTED);
    }

    @Override
    @Transactional(propagation = Propagation.MANDATORY)
    public void record(RegisterOperation operation) {
        try {
            directory.receive(read(operation.payload()));
        } catch (InvalidCustomerException e) {
            throw new OperationRejectedException("The customer breaks a rule of the core: " + e.getMessage());
        }
    }

    private static RegisterCustomer read(JsonNode payload) {
        JsonNode fiscalNode = payload.get("fiscal");
        CustomerFiscal fiscal = fiscalNode == null || fiscalNode.isNull() ? null : new CustomerFiscal(
                Payload.text(fiscalNode, "rfc"), Payload.text(fiscalNode, "legalName"), Payload.text(fiscalNode, "taxRegime"),
                Payload.text(fiscalNode, "postalCode"), Payload.text(fiscalNode, "cfdiUse"));
        CustomerDraft draft = new CustomerDraft(Payload.text(payload, "name"), Payload.nullableText(payload, "phone"),
                Payload.nullableText(payload, "email"), fiscal, Payload.nullableText(payload, "notes"),
                payload.get("isActive").asBoolean());
        JsonNode privacy = payload.get("privacy");
        return new RegisterCustomer(Payload.uuid(payload, "customerId"), draft, payload.get("erased").asBoolean(),
                (int) Payload.number(privacy, "noticeVersion"), Payload.moment(privacy, "acceptedAt").toInstant(),
                Payload.uuid(privacy, "recordedBy"), Payload.number(payload, "revision"), Payload.uuid(payload, "savedBy"),
                payload.hasNonNull("creditLimitCents") ? Long.valueOf(Payload.number(payload, "creditLimitCents")) : null);
    }
}
