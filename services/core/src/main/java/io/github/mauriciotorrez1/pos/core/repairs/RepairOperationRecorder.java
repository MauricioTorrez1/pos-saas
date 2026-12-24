package io.github.mauriciotorrez1.pos.core.repairs;

import io.github.mauriciotorrez1.pos.ingest.OperationRecorder;
import io.github.mauriciotorrez1.pos.ingest.OperationRejectedException;
import io.github.mauriciotorrez1.pos.ingest.Payload;
import io.github.mauriciotorrez1.pos.ingest.RegisterOperation;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.Objects;
import java.util.Set;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;

/**
 * Stores the repair orders the registers receive and the changes of their state (F2-17, F2-19, ADR 0132), the spare parts
 * that go into a device (F2-22) and the delivery with its charge and warranty (F2-23, ADR 0135). The schema already checked
 * the shape. An order, a change or a part that the core already has, by its own id, is skipped, so a register that resends
 * it with another opId does not repeat it. A change whose starting state is not the stored one, or that the state machine
 * does not allow, goes to quarantine and is logged; so does a part of an order that is not being repaired, a part put back
 * beyond what was used, and a delivery whose amounts do not add up. A delivery carries its payments in cash, card or transfer
 * (F2-23b), and a warranty claim names the delivered order it is the warranty of and is delivered without a charge (F2-25,
 * ADR 0138).
 */
@Component
class RepairOperationRecorder implements OperationRecorder {

    static final String REPAIR_ORDER_RECEIVED = "repair_order.received";
    static final String REPAIR_ORDER_STATUS_CHANGED = "repair_order.status_changed";
    static final String REPAIR_ORDER_PART_USED = "repair_order.part_used";

    private static final Logger LOG = LoggerFactory.getLogger(RepairOperationRecorder.class);

    private static final String INSERT_ORDER = """
            INSERT INTO repair_order (id, op_id, register_id, folio, customer_id, customer_name, customer_phone, device, serial_number,
                accessories, reported_fault, condition, estimate_cents, deposit_cents, cash_movement_id, received_by, received_at,
                warranty_of_order_id, warranty_authorized_by)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT (tenant_id, id) DO NOTHING
            """;
    private static final String FOLIO_OWNER = "SELECT id FROM repair_order WHERE folio = ?";
    private static final String ORDER_EXISTS = "SELECT count(*) FROM repair_order WHERE id = ?";
    private static final String CHANGE_EXISTS = "SELECT count(*) FROM repair_status_change WHERE id = ?";
    // A lock of the transaction per order queues two changes of the same order, so both never read the same last step. It is
    // an advisory lock because SELECT ... FOR UPDATE needs the UPDATE privilege that pos_app does not have on these tables.
    private static final String LOCK_ORDER = "SELECT pg_advisory_xact_lock(hashtextextended(?::text, 0))";
    private static final String LAST_CHANGE = """
            SELECT step, to_status FROM repair_status_change WHERE order_id = ? ORDER BY step DESC LIMIT 1
            """;
    private static final String INSERT_CHANGE = """
            INSERT INTO repair_status_change (id, op_id, register_id, order_id, step, from_status, to_status, estimate_cents, note,
                cash_movement_id, changed_by, authorized_by, changed_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """;
    private static final String ORDER_DEPOSIT = "SELECT deposit_cents FROM repair_order WHERE id = ?";
    private static final String ORDER_FOLIO = "SELECT folio FROM repair_order WHERE id = ?";
    private static final String ORDER_CLAIMS_WARRANTY = "SELECT warranty_of_order_id IS NOT NULL FROM repair_order WHERE id = ?";
    private static final String ORDER_DELIVERED = "SELECT count(*) FROM repair_delivery WHERE order_id = ?";
    private static final String INSERT_PAYMENT = """
            INSERT INTO repair_payment (id, op_id, register_id, delivery_id, method, amount_cents, reference, local_folio, cash_movement_id,
                recorded_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """;
    private static final String INSERT_DELIVERY = """
            INSERT INTO repair_delivery (id, op_id, register_id, order_id, change_id, total_cents, deposit_cents, balance_cents,
                cash_movement_id, warranty_days, warranty_until, delivered_by, delivered_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """;
    private static final String PART_EXISTS = "SELECT count(*) FROM repair_part WHERE id = ?";
    private static final String PART_NET = """
            SELECT coalesce(sum(quantity_milli), 0) FROM repair_part WHERE order_id = ? AND product_id = ?
            """;
    private static final String INSERT_PART = """
            INSERT INTO repair_part (id, op_id, register_id, order_id, product_id, product_name, unit, quantity_milli, unit_price_e4,
                used_by, used_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """;
    // The part takes its stock out of the same ledger the adjustments use, with the same id as the part.
    private static final String INSERT_PART_MOVEMENT = """
            INSERT INTO stock_movement (id, op_id, product_id, type, quantity_milli, reason, user_id, occurred_at)
            VALUES (?, ?, ?, 'repair_part', ?, ?, ?, ?)
            """;

    private final JdbcTemplate jdbc;

    RepairOperationRecorder(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    @Override
    public Set<String> types() {
        return Set.of(REPAIR_ORDER_RECEIVED, REPAIR_ORDER_STATUS_CHANGED, REPAIR_ORDER_PART_USED);
    }

    @Override
    @Transactional(propagation = Propagation.MANDATORY)
    public void record(RegisterOperation operation) {
        switch (operation.type()) {
            case REPAIR_ORDER_RECEIVED -> recordOrder(operation);
            case REPAIR_ORDER_PART_USED -> recordPart(operation);
            default -> recordChange(operation);
        }
    }

    private void recordOrder(RegisterOperation operation) {
        JsonNode payload = operation.payload();
        UUID orderId = Payload.uuid(payload, "orderId");
        String folio = Payload.text(payload, "folio");
        List<UUID> owners = jdbc.queryForList(FOLIO_OWNER, UUID.class, folio);
        if (!owners.isEmpty() && !owners.contains(orderId)) {
            // Two registers whose codes end the same would give the same folio (ADR 0126); the owner must see it.
            throw rejected("The folio " + folio + " already belongs to another repair order");
        }
        long depositCents = Payload.number(payload, "depositCents");
        Long estimateCents = nullableNumber(payload, "estimateCents");
        if (estimateCents != null && depositCents > estimateCents) {
            throw rejected("The deposit of " + folio + " is above its estimate");
        }
        WarrantyClaim claim = warrantyClaim(payload.get("warrantyOf"), folio, depositCents);
        jdbc.update(INSERT_ORDER, orderId, operation.opId(), operation.registerId(), folio, Payload.nullableUuid(payload, "customerId"),
                Payload.text(payload, "customerName"), Payload.text(payload, "customerPhone"), Payload.text(payload, "device"),
                Payload.nullableText(payload, "serialNumber"), Payload.nullableText(payload, "accessories"),
                Payload.text(payload, "reportedFault"), Payload.nullableText(payload, "condition"), estimateCents, depositCents,
                Payload.nullableUuid(payload, "cashMovementId"), Payload.uuid(payload, "receivedBy"),
                Payload.moment(payload, "receivedAt"), claim == null ? null : claim.orderId(), claim == null ? null : claim.authorizedBy());
    }

    /**
     * Reads the order a warranty claim is the warranty of (F2-25, ADR 0138). The register already checked the warranty with
     * its own clock, or an owner opened it anyway; the core only checks that the original was delivered and that the claim
     * brings no deposit.
     */
    private WarrantyClaim warrantyClaim(JsonNode warrantyOf, String folio, long depositCents) {
        if (warrantyOf == null || warrantyOf.isNull()) {
            return null;
        }
        UUID originalId = Payload.uuid(warrantyOf, "orderId");
        if (count(ORDER_DELIVERED, originalId) == 0) {
            throw rejected("The warranty claim " + folio + " is for a repair order the core has not seen delivered");
        }
        if (depositCents != 0) {
            throw rejected("The warranty claim " + folio + " brings a deposit");
        }
        return new WarrantyClaim(originalId, Payload.nullableUuid(warrantyOf, "authorizedBy"));
    }

    private void recordChange(RegisterOperation operation) {
        JsonNode payload = operation.payload();
        UUID changeId = Payload.uuid(payload, "changeId");
        if (count(CHANGE_EXISTS, changeId) > 0) {
            return;
        }
        UUID orderId = Payload.uuid(payload, "orderId");
        if (count(ORDER_EXISTS, orderId) == 0) {
            throw rejected("The change is for a repair order the core does not have");
        }
        jdbc.query(LOCK_ORDER, row -> { }, orderId.toString());
        RepairStatus from = status(Payload.text(payload, "fromStatus"));
        RepairStatus to = status(Payload.text(payload, "toStatus"));
        List<StoredStep> last = lastStep(orderId);
        int nextStep = last.isEmpty() ? 1 : last.getFirst().step() + 1;
        RepairStatus current = currentStatus(last);
        if (from != current) {
            throw rejected("The repair order is " + current.code() + ", not " + from.code());
        }
        if (!current.canMoveTo(to)) {
            throw rejected("A repair order can not go from " + current.code() + " to " + to.code());
        }
        jdbc.update(INSERT_CHANGE, changeId, operation.opId(), operation.registerId(), orderId, nextStep, from.code(), to.code(),
                nullableNumber(payload, "estimateCents"), Payload.nullableText(payload, "note"), Payload.nullableUuid(payload, "cashMovementId"),
                Payload.uuid(payload, "changedBy"), Payload.nullableUuid(payload, "authorizedBy"), Payload.moment(payload, "changedAt"));
        JsonNode delivery = payload.get("delivery");
        // A register from before F2-23 delivers without the delivery; the change is kept as it came.
        if (delivery != null && !delivery.isNull()) {
            recordDelivery(operation, orderId, changeId, delivery);
        }
    }

    private void recordDelivery(RegisterOperation operation, UUID orderId, UUID changeId, JsonNode delivery) {
        long totalCents = Payload.number(delivery, "totalCents");
        long depositCents = Payload.number(delivery, "depositCents");
        long balanceCents = Payload.number(delivery, "balanceCents");
        Long storedDeposit = jdbc.queryForObject(ORDER_DEPOSIT, Long.class, orderId);
        if (storedDeposit == null || depositCents != storedDeposit) {
            throw rejected("The delivery takes off a deposit of " + depositCents + " but the order received " + storedDeposit);
        }
        if (balanceCents != totalCents - depositCents) {
            throw rejected("The balance of a delivery must be its total less the deposit");
        }
        if (totalCents != 0 && Boolean.TRUE.equals(jdbc.queryForObject(ORDER_CLAIMS_WARRANTY, Boolean.class, orderId))) {
            throw rejected("A warranty claim is delivered without a charge");
        }
        UUID cashMovementId = Payload.nullableUuid(delivery, "cashMovementId");
        JsonNode payments = delivery.get("payments");
        boolean hasPayments = payments != null && !payments.isNull();
        if (hasPayments) {
            checkPayments(payments, balanceCents, cashMovementId);
        } else if ((balanceCents > 0) != (cashMovementId != null)) {
            // A register from before F2-23b charged the whole balance in cash.
            throw rejected("A delivery without its payments charges the balance in cash");
        }
        JsonNode payload = operation.payload();
        UUID deliveryId = Payload.uuid(delivery, "deliveryId");
        OffsetDateTime deliveredAt = Payload.moment(payload, "changedAt");
        jdbc.update(INSERT_DELIVERY, deliveryId, operation.opId(), operation.registerId(), orderId, changeId, totalCents,
                depositCents, balanceCents, cashMovementId, Payload.number(delivery, "warrantyDays"),
                Payload.nullableDate(delivery, "warrantyUntil"), Payload.uuid(payload, "changedBy"), deliveredAt);
        if (hasPayments) {
            for (JsonNode payment : payments) {
                jdbc.update(INSERT_PAYMENT, Payload.uuid(payment, "paymentId"), operation.opId(), operation.registerId(), deliveryId,
                        Payload.text(payment, "method"), Payload.number(payment, "amountCents"), Payload.nullableText(payment, "reference"),
                        Payload.nullableText(payment, "localFolio"), Payload.nullableUuid(payment, "cashMovementId"), deliveredAt);
            }
        }
    }

    /**
     * Checks the payments of a delivery (F2-23b, ADR 0138): they add up to the balance, and only the cash one brings the cash
     * movement, which is the one the delivery names.
     */
    private static void checkPayments(JsonNode payments, long balanceCents, UUID cashMovementId) {
        long paidCents = 0;
        UUID cashMovementOfPayments = null;
        for (JsonNode payment : payments) {
            paidCents = Math.addExact(paidCents, Payload.number(payment, "amountCents"));
            UUID movement = Payload.nullableUuid(payment, "cashMovementId");
            if (movement != null) {
                if (cashMovementOfPayments != null) {
                    throw rejected("A delivery is paid in cash once");
                }
                cashMovementOfPayments = movement;
            }
        }
        if (paidCents != balanceCents) {
            throw rejected("The payments of a delivery add up to " + paidCents + " but its balance is " + balanceCents);
        }
        if (!Objects.equals(cashMovementOfPayments, cashMovementId)) {
            throw rejected("The cash payment of a delivery must bring the cash movement of the delivery");
        }
    }

    private void recordPart(RegisterOperation operation) {
        JsonNode payload = operation.payload();
        UUID partId = Payload.uuid(payload, "partId");
        if (count(PART_EXISTS, partId) > 0) {
            return;
        }
        UUID orderId = Payload.uuid(payload, "orderId");
        if (count(ORDER_EXISTS, orderId) == 0) {
            throw rejected("The spare part is for a repair order the core does not have");
        }
        jdbc.query(LOCK_ORDER, row -> { }, orderId.toString());
        RepairStatus current = currentStatus(lastStep(orderId));
        if (current != RepairStatus.IN_REPAIR && current != RepairStatus.WAITING_PART) {
            throw rejected("A spare part can not be used while the repair order is " + current.code());
        }
        UUID productId = Payload.uuid(payload, "productId");
        long quantityMilli = Payload.number(payload, "quantityMilli");
        Long used = jdbc.queryForObject(PART_NET, Long.class, orderId, productId);
        if ((used == null ? 0 : used) + quantityMilli < 0) {
            throw rejected("More of a spare part goes back than the repair order used");
        }
        UUID usedBy = Payload.uuid(payload, "usedBy");
        OffsetDateTime usedAt = Payload.moment(payload, "usedAt");
        jdbc.update(INSERT_PART, partId, operation.opId(), operation.registerId(), orderId, productId, Payload.text(payload, "productName"),
                Payload.text(payload, "unit"), quantityMilli, Payload.number(payload, "unitPriceE4"), usedBy, usedAt);
        String folio = jdbc.queryForObject(ORDER_FOLIO, String.class, orderId);
        jdbc.update(INSERT_PART_MOVEMENT, partId, operation.opId(), productId, -quantityMilli, "Refacción de la reparación " + folio, usedBy, usedAt);
    }

    private List<StoredStep> lastStep(UUID orderId) {
        return jdbc.query(LAST_CHANGE, (row, index) -> new StoredStep(row.getInt("step"), row.getString("to_status")), orderId);
    }

    private static RepairStatus currentStatus(List<StoredStep> last) {
        return last.isEmpty() ? RepairStatus.RECEIVED : status(last.getFirst().toStatus());
    }

    private static RepairStatus status(String code) {
        return RepairStatus.fromCode(code).orElseThrow(() -> rejected("Unknown repair state " + code));
    }

    private static OperationRejectedException rejected(String reason) {
        LOG.warn("Repair operation rejected: {}", reason);
        return new OperationRejectedException(reason);
    }

    private int count(String sql, UUID id) {
        Integer found = jdbc.queryForObject(sql, Integer.class, id);
        return found == null ? 0 : found;
    }

    private static Long nullableNumber(JsonNode payload, String field) {
        JsonNode value = payload.get(field);
        return value == null || value.isNull() ? null : Payload.number(payload, field);
    }

    private record StoredStep(int step, String toStatus) {
    }

    private record WarrantyClaim(UUID orderId, UUID authorizedBy) {
    }
}
