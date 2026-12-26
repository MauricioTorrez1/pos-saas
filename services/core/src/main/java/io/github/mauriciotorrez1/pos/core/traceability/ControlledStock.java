package io.github.mauriciotorrez1.pos.core.traceability;

import io.github.mauriciotorrez1.pos.core.reporting.AuditEntry;
import io.github.mauriciotorrez1.pos.core.reporting.AuditLog;
import io.github.mauriciotorrez1.pos.ingest.OperationRejectedException;
import io.github.mauriciotorrez1.pos.ingest.Payload;
import io.github.mauriciotorrez1.pos.ingest.RegisterOperation;
import java.time.LocalDate;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ObjectNode;

/**
 * Writes the lots, serials and age checks that come inside the operations of other modules (ADR 0147). The sales, the
 * purchasing and the inventory call it in the transaction of their own operation, after their rows are written.
 *
 * <p>The register already checked everything and the customer already paid, so a lot or a serial that does not fit is
 * never a reason to send a sale to quarantine: a serial that already belongs to another product, or a serial received or
 * registered while it is still in the store, is kept for the owner in the audit log as {@code serial.duplicate} and left out of
 * its ledger. Only the receipt of a serial is the moment it enters the store; a sale of a serial the core has never
 * seen (it arrived before the core knew it, or a register sold it as new) writes it down with the sale.
 */
@Service
public class ControlledStock {

    /** The action of the audit entry of a serial that could not be linked. */
    static final String SERIAL_DUPLICATE = "serial.duplicate";
    /** The action of the audit entry of stock registered into lots or serials. */
    static final String STOCK_REGISTERED = "controlled_stock.registered";

    private static final JsonMapper JSON = JsonMapper.builder().build();

    private final JdbcTemplate jdbc;
    private final AuditLog auditLog;

    ControlledStock(JdbcTemplate jdbc, AuditLog auditLog) {
        this.jdbc = jdbc;
        this.auditLog = auditLog;
    }

    /**
     * Writes what a completed sale took from each lot and which serials it sold, and its age check, when it has them.
     *
     * @param operation the {@code sale.completed} operation, already stored by the sales
     * @throws org.springframework.transaction.IllegalTransactionStateException if no transaction is active
     */
    @Transactional(propagation = Propagation.MANDATORY)
    public void recordSale(RegisterOperation operation) {
        JsonNode sale = operation.payload();
        UUID saleId = Payload.uuid(sale, "saleId");
        UUID cashierId = Payload.nullableUuid(sale, "cashierId");
        for (JsonNode line : sale.get("lines")) {
            UUID lineId = Payload.uuid(line, "id");
            UUID productId = Payload.uuid(line, "productId");
            forEach(line.get("lots"), take -> moveLot(productId, take, Movement.SALE, "sale_line", lineId, -Payload.number(take, "quantityMilli"), operation));
            forEach(line.get("serials"), serial -> moveSerial(productId, serial.asString(), Movement.SALE, "sale_line", lineId, operation, cashierId));
        }
        JsonNode ageCheck = sale.get("ageCheck");
        if (ageCheck != null && !ageCheck.isNull()) {
            jdbc.update("INSERT INTO sale_age_check (sale_id, confirmed_by, confirmed_at) VALUES (?, ?, ?)",
                    saleId, Payload.uuid(ageCheck, "confirmedBy"), Payload.moment(ageCheck, "confirmedAt"));
        }
    }

    /**
     * Writes the lots and serials that a return brought back.
     *
     * @param operation the {@code return.registered} operation, already stored by the sales
     */
    @Transactional(propagation = Propagation.MANDATORY)
    public void recordReturn(RegisterOperation operation) {
        JsonNode payload = operation.payload();
        UUID requestedBy = Payload.nullableUuid(payload, "requestedBy");
        for (JsonNode line : payload.get("lines")) {
            UUID lineId = Payload.uuid(line, "id");
            Optional<UUID> productId = productOfSaleLine(Payload.uuid(line, "saleLineId"));
            if (productId.isEmpty()) {
                continue;
            }
            forEach(line.get("lots"), take -> moveLot(productId.get(), take, Movement.RETURN, "return_line", lineId, Payload.number(take, "quantityMilli"), operation));
            forEach(line.get("serials"), serial -> moveSerial(productId.get(), serial.asString(), Movement.RETURN, "return_line", lineId, operation, requestedBy));
        }
    }

    /**
     * Writes the lots and serials that arrived with a receipt of goods.
     *
     * @param operation the {@code purchase_receipt.recorded} operation, already stored by the purchasing
     */
    @Transactional(propagation = Propagation.MANDATORY)
    public void recordReceipt(RegisterOperation operation) {
        JsonNode payload = operation.payload();
        UUID receivedBy = Payload.nullableUuid(payload, "receivedBy");
        for (JsonNode line : payload.get("lines")) {
            UUID lineId = Payload.uuid(line, "lineId");
            UUID productId = Payload.uuid(line, "productId");
            forEach(line.get("lots"), take -> moveLot(productId, take, Movement.RECEIPT, "receipt_line", lineId, Payload.number(take, "quantityMilli"), operation));
            forEach(line.get("serials"), serial -> moveSerial(productId, serial.asString(), Movement.RECEIPT, "receipt_line", lineId, operation, receivedBy));
        }
    }

    /**
     * Writes the lot that a write-off took out, such as one that expired. A stock adjustment without a lot writes nothing.
     *
     * @param operation the {@code stock.adjusted} operation, already stored by the inventory
     */
    @Transactional(propagation = Propagation.MANDATORY)
    public void recordWriteOff(RegisterOperation operation) {
        JsonNode payload = operation.payload();
        JsonNode lot = payload.get("lot");
        if (lot == null || lot.isNull()) {
            return;
        }
        ObjectNode take = JSON.createObjectNode();
        take.put("lotId", Payload.uuid(lot, "lotId").toString());
        take.put("code", Payload.text(lot, "code"));
        take.set("expiresOn", lot.get("expiresOn"));
        moveLot(Payload.uuid(payload, "productId"), take, Movement.WRITE_OFF, "adjustment", Payload.uuid(payload, "movementId"),
                Payload.number(payload, "quantityMilli"), operation);
    }

    /**
     * Writes the stock already on the shelf that the owner put into lots or serials ({@code controlled_stock.registered}).
     * The stock of the product does not move.
     *
     * @param operation the operation
     * @throws OperationRejectedException if the entry was already recorded by another operation
     */
    @Transactional(propagation = Propagation.MANDATORY)
    void recordRegistration(RegisterOperation operation) {
        JsonNode payload = operation.payload();
        UUID entryId = Payload.uuid(payload, "entryId");
        UUID productId = Payload.uuid(payload, "productId");
        UUID registeredBy = Payload.uuid(payload, "registeredBy");
        if (alreadyRegistered(entryId)) {
            throw new OperationRejectedException("The stock was already registered by another operation");
        }
        forEach(payload.get("lots"), take -> moveLot(productId, take, Movement.REGISTRATION, "registration", entryId, Payload.number(take, "quantityMilli"), operation));
        forEach(payload.get("serials"), serial -> moveSerial(productId, serial.asString(), Movement.REGISTRATION, "registration", entryId, operation, registeredBy));
        ObjectNode value = JSON.createObjectNode();
        value.put("productId", productId.toString());
        value.put("authorizedBy", Payload.uuid(payload, "authorizedBy").toString());
        value.set("lots", payload.get("lots"));
        value.set("serials", payload.get("serials"));
        auditLog.record(new AuditEntry(registeredBy, STOCK_REGISTERED, "product", productId, null, value.toString()));
    }

    /** How a lot or a serial moved, as the ledgers write it. */
    private enum Movement {
        RECEIPT("receipt"), REGISTRATION("registration"), SALE("sale"), RETURN("return"), WRITE_OFF("write_off");

        private final String code;

        Movement(String code) {
            this.code = code;
        }

        /** Whether the piece arrives at the store for the first time, as opposed to coming back from a sale. */
        boolean entersTheStore() {
            return this == RECEIPT || this == REGISTRATION;
        }
    }

    private void moveLot(UUID productId, JsonNode take, Movement movement, String source, UUID sourceId, long quantityMilli,
                         RegisterOperation operation) {
        UUID lotId = lotOf(productId, Payload.uuid(take, "lotId"), Payload.text(take, "code"), Payload.nullableDate(take, "expiresOn"));
        jdbc.update("""
                INSERT INTO stock_lot_movement (lot_id, product_id, kind, quantity_milli, source, source_id, op_id, occurred_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT (tenant_id, source, source_id, lot_id) DO NOTHING
                """, lotId, productId, movement.code, quantityMilli, source, sourceId, operation.opId(), Payload.at(operation.occurredAt()));
    }

    /** The lot of a product with that code: the one the core already knows, or a new one with the id the register gave it. */
    private UUID lotOf(UUID productId, UUID registerLotId, String code, LocalDate expiresOn) {
        jdbc.update("""
                INSERT INTO stock_lot (id, product_id, code, expires_on) VALUES (?, ?, ?, ?)
                ON CONFLICT DO NOTHING
                """, registerLotId, productId, code, expiresOn);
        return jdbc.queryForObject("SELECT id FROM stock_lot WHERE product_id = ? AND code = ?", UUID.class, productId, code);
    }

    private void moveSerial(UUID productId, String serialNumber, Movement movement, String source, UUID sourceId,
                            RegisterOperation operation, UUID actorId) {
        Optional<KnownSerial> known = serialOf(serialNumber);
        if (known.isPresent() && !known.get().productId().equals(productId)) {
            auditDuplicate(actorId, productId, serialNumber, "it belongs to another product", known.get().id(), operation);
            return;
        }
        if (known.isPresent() && movement.entersTheStore() && known.get().inStore()) {
            auditDuplicate(actorId, productId, serialNumber, "it is already in the store", known.get().id(), operation);
            return;
        }
        UUID serialId = known.map(KnownSerial::id).orElseGet(() -> insertSerial(productId, serialNumber));
        jdbc.update("""
                INSERT INTO serial_movement (serial_id, kind, source, source_id, op_id, occurred_at) VALUES (?, ?, ?, ?, ?, ?)
                ON CONFLICT (tenant_id, source, source_id, serial_id) DO NOTHING
                """, serialId, movement.code, source, sourceId, operation.opId(), Payload.at(operation.occurredAt()));
    }

    private UUID insertSerial(UUID productId, String serialNumber) {
        return jdbc.queryForObject("INSERT INTO product_serial (product_id, serial_number) VALUES (?, ?) RETURNING id",
                UUID.class, productId, serialNumber);
    }

    /** A serial the core already has, and whether its last movement left it in the store. */
    private record KnownSerial(UUID id, UUID productId, boolean inStore) {
    }

    private Optional<KnownSerial> serialOf(String serialNumber) {
        List<KnownSerial> rows = jdbc.query("""
                SELECT s.id, s.product_id,
                       (SELECT m.kind FROM serial_movement m WHERE m.serial_id = s.id ORDER BY m.occurred_at DESC, m.id DESC LIMIT 1) AS last_kind
                FROM product_serial s WHERE s.serial_number = ?
                """, (rs, n) -> {
            String lastKind = rs.getString("last_kind");
            boolean inStore = lastKind != null && !Movement.SALE.code.equals(lastKind);
            return new KnownSerial(rs.getObject("id", UUID.class), rs.getObject("product_id", UUID.class), inStore);
        }, serialNumber);
        return rows.stream().findFirst();
    }

    private void auditDuplicate(UUID actorId, UUID productId, String serialNumber, String why, UUID serialId, RegisterOperation operation) {
        ObjectNode value = JSON.createObjectNode();
        value.put("serialNumber", serialNumber);
        value.put("productId", productId.toString());
        value.put("why", why);
        value.put("opId", operation.opId().toString());
        value.put("operationType", operation.type());
        auditLog.record(new AuditEntry(actorId, SERIAL_DUPLICATE, "product_serial", serialId, null, value.toString()));
    }

    private Optional<UUID> productOfSaleLine(UUID saleLineId) {
        return jdbc.queryForList("SELECT product_id FROM sale_line WHERE id = ?", UUID.class, saleLineId).stream().findFirst();
    }

    private boolean alreadyRegistered(UUID entryId) {
        return Boolean.TRUE.equals(jdbc.queryForObject("""
                SELECT EXISTS (SELECT 1 FROM stock_lot_movement WHERE source = 'registration' AND source_id = ?)
                    OR EXISTS (SELECT 1 FROM serial_movement WHERE source = 'registration' AND source_id = ?)
                """, Boolean.class, entryId, entryId));
    }

    private static void forEach(JsonNode array, java.util.function.Consumer<JsonNode> action) {
        if (array != null && array.isArray()) {
            array.forEach(action);
        }
    }
}
