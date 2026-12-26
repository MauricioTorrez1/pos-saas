package io.github.mauriciotorrez1.pos.core.branches;

import java.time.Instant;
import java.time.LocalDate;
import java.util.List;
import java.util.UUID;

/**
 * A transfer of stock between two branches as the panel and the registers see it (F4-06, ADR 0151).
 *
 * @param id                  the transfer, the UUIDv7 the sending register gave it
 * @param sourceBranchId      where the goods left
 * @param destinationBranchId where they go
 * @param sentBy              who sent them
 * @param sentAt              when they were sent, on the register
 * @param note                what the sender wrote, or {@code null}
 * @param status              {@link #SENT}, {@link #RECEIVED} or {@link #RECEIVED_WITH_DIFFERENCES}
 * @param receivedBy          who received them, or {@code null} while they are on their way
 * @param receivedAt          when they were received, on the register, or {@code null}
 * @param receivedNote        what the receiver wrote, or {@code null}
 * @param lines               what was sent, in order
 */
public record TransferView(UUID id, UUID sourceBranchId, UUID destinationBranchId, UUID sentBy, Instant sentAt, String note,
                           String status, UUID receivedBy, Instant receivedAt, String receivedNote, List<Line> lines) {

    /** Sent and not received yet. */
    public static final String SENT = "sent";
    /** Received as it was sent. */
    public static final String RECEIVED = "received";
    /** Received with another quantity in at least one line. */
    public static final String RECEIVED_WITH_DIFFERENCES = "received_with_differences";
    /** Every state, as a filter accepts them. */
    public static final List<String> STATUSES = List.of(SENT, RECEIVED, RECEIVED_WITH_DIFFERENCES);

    /**
     * One product of a transfer.
     *
     * @param lineId        the line
     * @param productId     the product
     * @param productName   its name in the catalog, or {@code null} when the catalog does not have it
     * @param unit          its base unit, or {@code null}
     * @param quantityMilli what was sent, in thousandths
     * @param receivedMilli what arrived, or {@code null} while it is on its way
     * @param lots          the lots it took, by code; empty for a product without lots
     * @param serials       the serial numbers it took; empty for a product without serials
     */
    public record Line(UUID lineId, UUID productId, String productName, String unit, long quantityMilli, Long receivedMilli,
                       List<LotTake> lots, List<String> serials) {
    }

    /**
     * What a line took out of one lot.
     *
     * @param lotId         the lot as the core knows it
     * @param code          its code
     * @param expiresOn     its expiry, or {@code null}
     * @param quantityMilli how much, in thousandths
     */
    public record LotTake(UUID lotId, String code, LocalDate expiresOn, long quantityMilli) {
    }
}
