package io.github.mauriciotorrez1.pos.core.catalog;

import io.github.mauriciotorrez1.pos.core.inventory.InventoryValuation;
import io.github.mauriciotorrez1.pos.core.inventory.StockReceipt;
import io.github.mauriciotorrez1.pos.ingest.OperationRecorder;
import io.github.mauriciotorrez1.pos.ingest.OperationRejectedException;
import io.github.mauriciotorrez1.pos.ingest.Payload;
import io.github.mauriciotorrez1.pos.ingest.RegisterOperation;
import io.github.mauriciotorrez1.pos.money.TaxFactor;
import io.github.mauriciotorrez1.pos.money.TaxRate;
import io.github.mauriciotorrez1.pos.money.Unit;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import java.util.function.Function;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;

/**
 * Stores the products that registers create and edit offline (ADR 0121): {@code product.created} becomes a product of
 * the catalog with the cost the owner typed and, when it came with stock, an {@code opening_balance} entry of the
 * inventory ledger; {@code product.updated} applies the edit and keeps a changed cost in the cost history. The stock
 * is never written on the product: it is always computed from the ledger.
 *
 * <p>The {@code opId} of the sync makes a replayed operation a duplicate before it gets here. What the core cannot
 * apply (a barcode another product already holds, an edit of a product it does not have yet) is rejected, so the
 * operation goes to quarantine for the owner and is never lost (ADRs 0057 and 0058).
 */
@Component
class RegisterProductRecorder implements OperationRecorder {

    static final String PRODUCT_CREATED = "product.created";
    static final String PRODUCT_UPDATED = "product.updated";

    private final JdbcTemplate jdbc;
    private final ProductCatalog catalog;
    private final InventoryValuation inventory;

    RegisterProductRecorder(JdbcTemplate jdbc, ProductCatalog catalog, InventoryValuation inventory) {
        this.jdbc = jdbc;
        this.catalog = catalog;
        this.inventory = inventory;
    }

    @Override
    public Set<String> types() {
        return Set.of(PRODUCT_CREATED, PRODUCT_UPDATED);
    }

    @Override
    @Transactional(propagation = Propagation.MANDATORY)
    public void record(RegisterOperation operation) {
        try {
            if (PRODUCT_CREATED.equals(operation.type())) {
                recordCreation(operation);
            } else {
                recordEdit(operation);
            }
        } catch (InvalidProductException | DuplicateCodeException | ProductNotFoundException refused) {
            throw new OperationRejectedException(refused.getMessage());
        }
    }

    private void recordCreation(RegisterOperation operation) {
        JsonNode payload = operation.payload();
        UUID productId = Payload.uuid(payload, "productId");
        UUID createdBy = Payload.uuid(payload, "createdBy");
        catalog.createFromRegister(new RegisterProduct(productId, operation.opId(), Payload.text(payload, "name"),
                Unit.fromCode(Payload.text(payload, "unit")), Payload.number(payload, "unitPriceE4"), tax(payload),
                nullableNumber(payload.get("unitCostE6")), texts(payload.get("barcodes")),
                payload.get("isActive").booleanValue(), createdBy, operation.occurredAt()));

        JsonNode initialStock = payload.get("initialStock");
        if (initialStock != null && !initialStock.isNull()) {
            inventory.recordReceipt(new StockReceipt(operation.opId(), productId, StockReceipt.Source.OPENING_BALANCE,
                    Payload.number(initialStock, "quantityMilli"), nullableNumber(initialStock.get("unitCostE6")),
                    operation.occurredAt(), createdBy, operation.registerId()));
        }
    }

    private void recordEdit(RegisterOperation operation) {
        JsonNode payload = operation.payload();
        UUID changeId = Payload.uuid(payload, "changeId");
        UUID productId = Payload.uuid(payload, "productId");
        if (alreadyApplied(changeId)) {
            throw new OperationRejectedException("The product edit was already recorded by another operation");
        }
        JsonNode changes = payload.get("changes");
        UUID changedBy = Payload.uuid(payload, "changedBy");
        List<String> discrepancies = catalog.applyRegisterEdit(new RegisterProductEdit(operation.opId(), productId,
                change(changes, "name", JsonNode::asString), change(changes, "unit", node -> Unit.fromCode(node.asString())),
                change(changes, "tax", RegisterProductRecorder::tax), change(changes, "unitCostE6", node -> node.longValue()),
                change(changes, "isActive", JsonNode::booleanValue), texts(changes.get("barcodesAdded")),
                texts(changes.get("barcodesRemoved")), changedBy, operation.occurredAt()));

        jdbc.update(connection -> {
            var statement = connection.prepareStatement("""
                    INSERT INTO product_register_change (id, op_id, product_id, changed_by, authorized_by, discrepancies,
                                                         occurred_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?)
                    """);
            statement.setObject(1, changeId);
            statement.setObject(2, operation.opId());
            statement.setObject(3, productId);
            statement.setObject(4, changedBy);
            statement.setObject(5, Payload.uuid(payload, "authorizedBy"));
            statement.setArray(6, connection.createArrayOf("text", discrepancies.toArray()));
            statement.setObject(7, Payload.at(operation.occurredAt()));
            return statement;
        });
    }

    private boolean alreadyApplied(UUID changeId) {
        return Boolean.TRUE.equals(jdbc.queryForObject(
                "SELECT EXISTS (SELECT 1 FROM product_register_change WHERE id = ?)", Boolean.class, changeId));
    }

    /** A field of {@code changes}, or {@code null} when the owner did not touch it. A JSON null value stays null. */
    private static <T> RegisterProductEdit.Change<T> change(JsonNode changes, String field, Function<JsonNode, T> read) {
        JsonNode change = changes.get(field);
        if (change == null || change.isNull()) {
            return null;
        }
        return new RegisterProductEdit.Change<>(valueOf(change.get("previous"), read), valueOf(change.get("new"), read));
    }

    private static <T> T valueOf(JsonNode node, Function<JsonNode, T> read) {
        return node == null || node.isNull() ? null : read.apply(node);
    }

    private static TaxRate tax(JsonNode node) {
        return new TaxRate(TaxFactor.fromCode(Payload.text(node, "taxFactor")), (int) Payload.number(node, "taxRateBp"));
    }

    private static Long nullableNumber(JsonNode node) {
        return node == null || node.isNull() ? null : node.longValue();
    }

    private static List<String> texts(JsonNode array) {
        List<String> values = new ArrayList<>();
        if (array != null && array.isArray()) {
            array.forEach(value -> values.add(value.asString()));
        }
        return values;
    }
}
