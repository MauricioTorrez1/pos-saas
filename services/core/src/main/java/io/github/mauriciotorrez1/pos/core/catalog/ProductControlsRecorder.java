package io.github.mauriciotorrez1.pos.core.catalog;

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

/**
 * Applies the controls the owner set on a product at a register ({@code product.controls_set}, F4-16, F4-17, F4-20,
 * ADR 0147): whether it is followed by lot, by serial or as a plain quantity, and whether it asks for the age of the
 * buyer. The change is kept once by its {@code changeId}, and a product the core does not have, or a serial on a product
 * not sold by the piece, goes to quarantine for the owner.
 */
@Component
class ProductControlsRecorder implements OperationRecorder {

    static final String PRODUCT_CONTROLS_SET = "product.controls_set";

    private final JdbcTemplate jdbc;
    private final ProductCatalog catalog;

    ProductControlsRecorder(JdbcTemplate jdbc, ProductCatalog catalog) {
        this.jdbc = jdbc;
        this.catalog = catalog;
    }

    @Override
    public Set<String> types() {
        return Set.of(PRODUCT_CONTROLS_SET);
    }

    @Override
    @Transactional(propagation = Propagation.MANDATORY)
    public void record(RegisterOperation operation) {
        var payload = operation.payload();
        UUID changeId = Payload.uuid(payload, "changeId");
        UUID productId = Payload.uuid(payload, "productId");
        UUID changedBy = Payload.uuid(payload, "changedBy");
        String tracking = Payload.text(payload, "tracking");
        boolean ageRestricted = payload.get("ageRestricted").booleanValue();
        if (Boolean.TRUE.equals(jdbc.queryForObject("SELECT EXISTS (SELECT 1 FROM product_controls_change WHERE id = ?)", Boolean.class, changeId))) {
            throw new OperationRejectedException("The change of controls was already recorded by another operation");
        }
        try {
            catalog.setControls(changedBy, productId, tracking, ageRestricted);
        } catch (ProductNotFoundException | InvalidProductException refused) {
            throw new OperationRejectedException(refused.getMessage());
        }
        jdbc.update("""
                INSERT INTO product_controls_change (id, op_id, product_id, stock_tracking, age_restricted, changed_by,
                                                     authorized_by, occurred_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """, changeId, operation.opId(), productId, tracking, ageRestricted, changedBy,
                Payload.uuid(payload, "authorizedBy"), Payload.at(operation.occurredAt()));
    }
}
