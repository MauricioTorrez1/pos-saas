package io.github.mauriciotorrez1.pos.core.traceability;

import io.github.mauriciotorrez1.pos.core.reporting.AuditEntry;
import io.github.mauriciotorrez1.pos.core.reporting.AuditLog;
import io.github.mauriciotorrez1.pos.feed.ChangePublisher;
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
 * Writes the lots, serials and age checks that come inside the operations of other modules (ADR 0148). The sales, the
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

    /** The source of the movements of a transfer line, once when sent and once when received (ADR 0151). */
    private static final String TRANSFER_SENT = "transfer_sent";
    private static final String TRANSFER_RECEIVED = "transfer_received";

    private static final JsonMapper JSON = JsonMapper.builder().build();

    private final JdbcTemplate jdbc;
    private final AuditLog auditLog;
    private final ChangePublisher publisher;

    ControlledStock(JdbcTemplate jdbc, AuditLog auditLog, ChangePublisher publisher) {
        this.jdbc = jdbc;
        this.auditLog = auditLog;
        this.publisher = publisher;
    }

    /**
     * Writes what a completed sale took from each lot and which serials it sold, its age check and the prescriptions of
     * its lines, when it has them.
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
            recordPrescription(saleId, lineId, line.get("prescription"));
        }
        JsonNode ageCheck = sale.get("ageCheck");
        if (ageCheck != null && !ageCheck.isNull()) {
            jdbc.update("INSERT INTO sale_age_check (sale_id, confirmed_by, confirmed_at) VALUES (?, ?, ?)",
                    saleId, Payload.uuid(ageCheck, "confirmedBy"), Payload.moment(ageCheck, "confirmedAt"));
        }
    }

    /** Writes the medical prescription a line was sold with, when it has one (F4-21, ADR 0157). */
    private void recordPrescription(UUID saleId, UUID lineId, JsonNode prescription) {
        if (prescription == null || prescription.isNull()) {
            return;
        }
        jdbc.update("""
                INSERT INTO sale_line_prescription (sale_line_id, sale_id, doctor_name, doctor_license, issued_on, folio, retained)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """, lineId, saleId, Payload.text(prescription, "doctorName"), Payload.text(prescription, "doctorLicense"),
                LocalDate.parse(Payload.text(prescription, "issuedOn")), Payload.nullableText(prescription, "folio"),
                prescription.get("retained").booleanValue());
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

    /**
     * Writes what a transfer took out of the lots and serials of its source branch when it was sent (F4-06, ADR 0151).
     *
     * @param operation the {@code stock.transfer_sent} operation, already stored by the branches
     * @param line      one line of its payload, with {@code lineId}, {@code productId} and optional {@code lots} or {@code serials}
     * @param sentBy    who sent it
     */
    @Transactional(propagation = Propagation.MANDATORY)
    public void recordTransferSent(RegisterOperation operation, JsonNode line, UUID sentBy) {
        UUID lineId = Payload.uuid(line, "lineId");
        UUID productId = Payload.uuid(line, "productId");
        forEach(line.get("lots"), take -> moveLot(productId, take, Movement.TRANSFER_OUT, TRANSFER_SENT, lineId, -Payload.number(take, "quantityMilli"), operation));
        forEach(line.get("serials"), serial -> moveSerial(productId, serial.asString(), Movement.TRANSFER_OUT, TRANSFER_SENT, lineId, operation, sentBy));
    }

    /**
     * Writes what entered the lots and serials of the destination branch when a transfer was received (F4-06, ADR 0151).
     *
     * @param operation  the {@code stock.transfer_received} operation, already stored by the branches
     * @param productId  the product of the line
     * @param line       one line of its payload, with {@code lineId} and optional {@code lots} or {@code serials}
     * @param receivedBy who received it
     */
    @Transactional(propagation = Propagation.MANDATORY)
    public void recordTransferReceived(RegisterOperation operation, UUID productId, JsonNode line, UUID receivedBy) {
        UUID lineId = Payload.uuid(line, "lineId");
        forEach(line.get("lots"), take -> moveLot(productId, take, Movement.TRANSFER_IN, TRANSFER_RECEIVED, lineId, Payload.number(take, "quantityMilli"), operation));
        forEach(line.get("serials"), serial -> moveSerial(productId, serial.asString(), Movement.TRANSFER_IN, TRANSFER_RECEIVED, lineId, operation, receivedBy));
    }

    /** How a lot or a serial moved, as the ledgers write it. */
    private enum Movement {
        RECEIPT("receipt"), REGISTRATION("registration"), SALE("sale"), RETURN("return"), WRITE_OFF("write_off"),
        TRANSFER_OUT("transfer_out"), TRANSFER_IN("transfer_in");

        private final String code;

        Movement(String code) {
            this.code = code;
        }

        /** Whether the piece arrives at the store for the first time, as opposed to coming back from a sale. */
        boolean entersTheStore() {
            return this == RECEIPT || this == REGISTRATION || this == TRANSFER_IN;
        }

        /** Whether the piece is no longer in any branch of the store after this movement: sold, or on its way. */
        static boolean leavesTheStore(String code) {
            return SALE.code.equals(code) || TRANSFER_OUT.code.equals(code);
        }
    }

    private void moveLot(UUID productId, JsonNode take, Movement movement, String source, UUID sourceId, long quantityMilli,
                         RegisterOperation operation) {
        String code = Payload.text(take, "code");
        LocalDate expiresOn = Payload.nullableDate(take, "expiresOn");
        UUID lotId = lotOf(productId, Payload.uuid(take, "lotId"), code, expiresOn);
        List<UUID> stored = jdbc.queryForList("""
                INSERT INTO stock_lot_movement (lot_id, product_id, kind, quantity_milli, source, source_id, op_id, occurred_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT (tenant_id, source, source_id, lot_id) DO NOTHING
                RETURNING id
                """, UUID.class, lotId, productId, movement.code, quantityMilli, source, sourceId, operation.opId(), Payload.at(operation.occurredAt()));
        if (stored.isEmpty()) {
            return;
        }
        // Every register of the branch learns the movement, so all of them see the same lots (ADR 0151).
        String expiry = jdbc.queryForObject("SELECT expires_on::text FROM stock_lot WHERE id = ?", String.class, lotId);
        ObjectNode payload = JSON.createObjectNode();
        payload.put("lotId", lotId.toString());
        payload.put("productId", productId.toString());
        payload.put("code", jdbc.queryForObject("SELECT code FROM stock_lot WHERE id = ?", String.class, lotId));
        if (expiry == null) {
            payload.putNull("expiresOn");
        } else {
            payload.put("expiresOn", expiry);
        }
        payload.put("kind", movement.code);
        payload.put("quantityMilli", quantityMilli);
        payload.put("source", source);
        payload.put("sourceId", sourceId.toString());
        payload.put("occurredAt", operation.occurredAt().toString());
        publisher.publishToBranch(ChangePublisher.LOT_MOVEMENT, stored.get(0), branchOf(operation), payload);
    }

    /** The branch of the register that sent an operation: a register never changes branch (ADR 0151). */
    private UUID branchOf(RegisterOperation operation) {
        List<UUID> branch = jdbc.queryForList("SELECT branch_id FROM register WHERE id = ?", UUID.class, operation.registerId());
        return branch.isEmpty() ? jdbc.queryForObject("SELECT main_branch_id()", UUID.class) : branch.get(0);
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
        List<UUID> stored = jdbc.queryForList("""
                INSERT INTO serial_movement (serial_id, kind, source, source_id, op_id, occurred_at) VALUES (?, ?, ?, ?, ?, ?)
                ON CONFLICT (tenant_id, source, source_id, serial_id) DO NOTHING
                RETURNING id
                """, UUID.class, serialId, movement.code, source, sourceId, operation.opId(), Payload.at(operation.occurredAt()));
        if (stored.isEmpty()) {
            return;
        }
        ObjectNode payload = JSON.createObjectNode();
        payload.put("serialId", serialId.toString());
        payload.put("productId", productId.toString());
        payload.put("serialNumber", serialNumber);
        payload.put("kind", movement.code);
        payload.put("source", source);
        payload.put("sourceId", sourceId.toString());
        payload.put("occurredAt", operation.occurredAt().toString());
        publisher.publishToBranch(ChangePublisher.SERIAL_MOVEMENT, stored.get(0), branchOf(operation), payload);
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
            boolean inStore = lastKind != null && !Movement.leavesTheStore(lastKind);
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
