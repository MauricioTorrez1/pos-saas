package io.github.mauriciotorrez1.pos.core.traceability;

import io.github.mauriciotorrez1.pos.ingest.OperationRecorder;
import io.github.mauriciotorrez1.pos.ingest.RegisterOperation;
import java.util.Set;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

/**
 * Stores the stock already on the shelf that the owner put into lots or serials when a product started being followed
 * ({@code controlled_stock.registered}, ADR 0148). Only the lot and serial ledgers move: the stock of the product was
 * already counted by the inventory.
 */
@Component
class ControlledStockRecorder implements OperationRecorder {

    static final String CONTROLLED_STOCK_REGISTERED = "controlled_stock.registered";

    private final ControlledStock controlledStock;

    ControlledStockRecorder(ControlledStock controlledStock) {
        this.controlledStock = controlledStock;
    }

    @Override
    public Set<String> types() {
        return Set.of(CONTROLLED_STOCK_REGISTERED);
    }

    @Override
    @Transactional(propagation = Propagation.MANDATORY)
    public void record(RegisterOperation operation) {
        controlledStock.recordRegistration(operation);
    }
}
