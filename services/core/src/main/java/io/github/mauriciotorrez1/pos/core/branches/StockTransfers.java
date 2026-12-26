package io.github.mauriciotorrez1.pos.core.branches;

import io.github.mauriciotorrez1.pos.core.reporting.AuditEntry;
import io.github.mauriciotorrez1.pos.core.reporting.AuditLog;
import io.github.mauriciotorrez1.pos.core.traceability.ControlledStock;
import io.github.mauriciotorrez1.pos.feed.ChangePublisher;
import io.github.mauriciotorrez1.pos.ingest.OperationRecorder;
import io.github.mauriciotorrez1.pos.ingest.OperationRejectedException;
import io.github.mauriciotorrez1.pos.ingest.Payload;
import io.github.mauriciotorrez1.pos.ingest.RegisterOperation;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ArrayNode;
import tools.jackson.databind.node.ObjectNode;

/**
 * Stores the transfers that registers send and receive (F4-06, ADR 0151). A transfer is a linked pair of movements of
 * the immutable ledger: what was sent leaves the source branch, and what arrived enters the destination. Neither side
 * is ever edited; its state comes from whether a receipt exists and whether it matches what was sent. After each change
 * the whole transfer is published to the branch feed of both branches, so their registers show the same thing.
 */
@Component
class StockTransfers implements OperationRecorder {

    static final String TRANSFER_SENT = "stock.transfer_sent";
    static final String TRANSFER_RECEIVED = "stock.transfer_received";
    /** The audit action of a second receipt of the same transfer, which does not count. */
    static final String DUPLICATE_RECEIPT = "stock_transfer.duplicate_receipt";

    private static final JsonMapper JSON = JsonMapper.builder().build();

    private final JdbcTemplate jdbc;
    private final AuditLog auditLog;
    private final ControlledStock controlledStock;
    private final ChangePublisher publisher;
    private final TransferQueries queries;

    StockTransfers(JdbcTemplate jdbc, AuditLog auditLog, ControlledStock controlledStock, ChangePublisher publisher,
                   TransferQueries queries) {
        this.jdbc = jdbc;
        this.auditLog = auditLog;
        this.controlledStock = controlledStock;
        this.publisher = publisher;
        this.queries = queries;
    }

    @Override
    public Set<String> types() {
        return Set.of(TRANSFER_SENT, TRANSFER_RECEIVED);
    }

    @Override
    @Transactional(propagation = Propagation.MANDATORY)
    public void record(RegisterOperation operation) {
        UUID transferId = TRANSFER_SENT.equals(operation.type()) ? recordSent(operation) : recordReceived(operation);
        if (transferId != null) {
            publish(transferId);
        }
    }

    private UUID recordSent(RegisterOperation operation) {
        JsonNode payload = operation.payload();
        UUID transferId = Payload.uuid(payload, "transferId");
        UUID source = Payload.uuid(payload, "sourceBranchId");
        UUID destination = Payload.uuid(payload, "destinationBranchId");
        UUID sentBy = Payload.uuid(payload, "sentBy");
        if (!source.equals(branchOfRegister(operation.registerId()))) {
            throw new OperationRejectedException("The transfer leaves a branch other than the one of the register that sent it");
        }
        if (source.equals(destination)) {
            throw new OperationRejectedException("A transfer goes to another branch");
        }
        if (!branchExists(destination)) {
            throw new OperationRejectedException("The business has no destination branch " + destination);
        }
        if (Boolean.TRUE.equals(jdbc.queryForObject("SELECT EXISTS (SELECT 1 FROM stock_transfer WHERE id = ?)", Boolean.class, transferId))) {
            throw new OperationRejectedException("The transfer was already recorded by another operation");
        }
        Set<UUID> lineIds = new HashSet<>();
        for (JsonNode line : payload.get("lines")) {
            if (!lineIds.add(Payload.uuid(line, "lineId"))) {
                throw new OperationRejectedException("Two lines of the transfer have the same id");
            }
        }
        if (lineIds.stream().anyMatch(this::lineExists)) {
            throw new OperationRejectedException("A line of the transfer belongs to another transfer");
        }
        jdbc.update("""
                INSERT INTO stock_transfer (id, op_id, source_branch_id, destination_branch_id, sent_by, note, sent_at)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """, transferId, operation.opId(), source, destination, sentBy, note(payload), Payload.at(operation.occurredAt()));
        int position = 0;
        for (JsonNode line : payload.get("lines")) {
            position++;
            jdbc.update("""
                    INSERT INTO stock_transfer_line (id, transfer_id, position, product_id, quantity_milli) VALUES (?, ?, ?, ?, ?)
                    """, Payload.uuid(line, "lineId"), transferId, position, Payload.uuid(line, "productId"), Payload.number(line, "quantityMilli"));
            controlledStock.recordTransferSent(operation, line, sentBy);
        }
        ObjectNode value = JSON.createObjectNode();
        value.put("sourceBranchId", source.toString());
        value.put("destinationBranchId", destination.toString());
        value.put("lines", position);
        if (payload.hasNonNull("authorizedBy")) {
            value.put("authorizedBy", Payload.uuid(payload, "authorizedBy").toString());
        }
        auditLog.record(new AuditEntry(sentBy, "stock_transfer.sent", "stock_transfer", transferId, null, value.toString()));
        return transferId;
    }

    /** Returns the transfer to publish again, or {@code null} when a second receipt changed nothing. */
    private UUID recordReceived(RegisterOperation operation) {
        JsonNode payload = operation.payload();
        UUID transferId = Payload.uuid(payload, "transferId");
        UUID receivedBy = Payload.uuid(payload, "receivedBy");
        List<UUID> destination = jdbc.queryForList("SELECT destination_branch_id FROM stock_transfer WHERE id = ?", UUID.class, transferId);
        if (destination.isEmpty()) {
            throw new OperationRejectedException("The core does not have the transfer " + transferId + " yet");
        }
        if (!destination.get(0).equals(branchOfRegister(operation.registerId()))) {
            throw new OperationRejectedException("The transfer is received by a register of a branch other than its destination");
        }
        Map<UUID, UUID> productOfLine = new HashMap<>();
        jdbc.query("SELECT id, product_id FROM stock_transfer_line WHERE transfer_id = ?",
                rs -> {
                    productOfLine.put(rs.getObject("id", UUID.class), rs.getObject("product_id", UUID.class));
                }, transferId);
        Set<UUID> given = new HashSet<>();
        for (JsonNode line : payload.get("lines")) {
            UUID lineId = Payload.uuid(line, "lineId");
            if (!productOfLine.containsKey(lineId) || !given.add(lineId)) {
                throw new OperationRejectedException("A line of the receipt is not a line of the transfer, or it comes twice");
            }
        }
        if (Boolean.TRUE.equals(jdbc.queryForObject("SELECT EXISTS (SELECT 1 FROM stock_transfer_receipt WHERE transfer_id = ?)",
                Boolean.class, transferId))) {
            // Two registers of the destination received it without internet: the first one counts (ADR 0151).
            ObjectNode value = JSON.createObjectNode();
            value.put("opId", operation.opId().toString());
            value.put("registerId", operation.registerId().toString());
            auditLog.record(new AuditEntry(receivedBy, DUPLICATE_RECEIPT, "stock_transfer", transferId, null, value.toString()));
            return null;
        }
        jdbc.update("""
                INSERT INTO stock_transfer_receipt (transfer_id, op_id, received_by, note, received_at) VALUES (?, ?, ?, ?, ?)
                """, transferId, operation.opId(), receivedBy, note(payload), Payload.at(operation.occurredAt()));
        Map<UUID, Long> received = new HashMap<>();
        for (JsonNode line : payload.get("lines")) {
            received.put(Payload.uuid(line, "lineId"), Payload.number(line, "receivedMilli"));
        }
        // A line the register did not list arrived with nothing.
        productOfLine.keySet().forEach(lineId -> jdbc.update("""
                INSERT INTO stock_transfer_receipt_line (line_id, transfer_id, received_milli) VALUES (?, ?, ?)
                """, lineId, transferId, received.getOrDefault(lineId, 0L)));
        for (JsonNode line : payload.get("lines")) {
            controlledStock.recordTransferReceived(operation, productOfLine.get(Payload.uuid(line, "lineId")), line, receivedBy);
        }
        Optional<TransferView> transfer = queries.find(transferId);
        ObjectNode value = JSON.createObjectNode();
        value.put("status", transfer.map(TransferView::status).orElse(TransferView.RECEIVED));
        auditLog.record(new AuditEntry(receivedBy, "stock_transfer.received", "stock_transfer", transferId, null, value.toString()));
        return transferId;
    }

    /** Publishes the whole transfer to the branch feed of its two branches. */
    private void publish(UUID transferId) {
        TransferView transfer = queries.find(transferId).orElseThrow();
        ObjectNode payload = JSON.createObjectNode();
        payload.put("sourceBranchId", transfer.sourceBranchId().toString());
        payload.put("destinationBranchId", transfer.destinationBranchId().toString());
        payload.put("sentBy", transfer.sentBy().toString());
        payload.put("sentAt", transfer.sentAt().toString());
        putNullable(payload, "note", transfer.note());
        payload.put("status", transfer.status());
        putNullable(payload, "receivedBy", transfer.receivedBy() == null ? null : transfer.receivedBy().toString());
        putNullable(payload, "receivedAt", transfer.receivedAt() == null ? null : transfer.receivedAt().toString());
        ArrayNode lines = payload.putArray("lines");
        for (TransferView.Line line : transfer.lines()) {
            ObjectNode item = lines.addObject();
            item.put("lineId", line.lineId().toString());
            item.put("productId", line.productId().toString());
            item.put("quantityMilli", line.quantityMilli());
            if (line.receivedMilli() == null) {
                item.putNull("receivedMilli");
            } else {
                item.put("receivedMilli", line.receivedMilli());
            }
            if (!line.lots().isEmpty()) {
                ArrayNode lots = item.putArray("lots");
                line.lots().forEach(lot -> {
                    ObjectNode take = lots.addObject();
                    take.put("lotId", lot.lotId().toString());
                    take.put("code", lot.code());
                    putNullable(take, "expiresOn", lot.expiresOn() == null ? null : lot.expiresOn().toString());
                    take.put("quantityMilli", lot.quantityMilli());
                });
            }
            if (!line.serials().isEmpty()) {
                ArrayNode serials = item.putArray("serials");
                line.serials().forEach(serials::add);
            }
        }
        publisher.publishToBranch(ChangePublisher.STOCK_TRANSFER, transferId, transfer.sourceBranchId(), payload);
        publisher.publishToBranch(ChangePublisher.STOCK_TRANSFER, transferId, transfer.destinationBranchId(), payload);
    }

    private UUID branchOfRegister(UUID registerId) {
        return jdbc.queryForList("SELECT branch_id FROM register WHERE id = ?", UUID.class, registerId).stream().findFirst().orElse(null);
    }

    private boolean branchExists(UUID branchId) {
        return Boolean.TRUE.equals(jdbc.queryForObject("SELECT EXISTS (SELECT 1 FROM branch WHERE id = ?)", Boolean.class, branchId));
    }

    private boolean lineExists(UUID lineId) {
        return Boolean.TRUE.equals(jdbc.queryForObject("SELECT EXISTS (SELECT 1 FROM stock_transfer_line WHERE id = ?)", Boolean.class, lineId));
    }

    private static String note(JsonNode payload) {
        JsonNode note = payload.get("note");
        return note == null || note.isNull() ? null : note.asString();
    }

    private static void putNullable(ObjectNode node, String field, String value) {
        if (value == null) {
            node.putNull(field);
        } else {
            node.put(field, value);
        }
    }
}
