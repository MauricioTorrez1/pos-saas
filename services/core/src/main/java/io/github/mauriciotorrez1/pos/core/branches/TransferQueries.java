package io.github.mauriciotorrez1.pos.core.branches;

import java.sql.Date;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Timestamp;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * Reads the transfers of the business with their lines, lots, serials and state (F4-06, ADR 0151). The state is
 * computed: no receipt means sent; a receipt where every line arrived as it was sent means received; anything else is
 * received with differences.
 */
@Service
public class TransferQueries {

    /** The most transfers one answer lists. */
    public static final int MAX_ROWS = 200;

    private static final String HEADERS = """
            SELECT t.id, t.source_branch_id, t.destination_branch_id, t.sent_by, t.sent_at, t.note,
                   r.received_by, r.received_at, r.note AS received_note, r.transfer_id IS NOT NULL AS received,
                   EXISTS (SELECT 1 FROM stock_transfer_line l
                             JOIN stock_transfer_receipt_line x ON x.tenant_id = l.tenant_id AND x.line_id = l.id
                            WHERE l.tenant_id = t.tenant_id AND l.transfer_id = t.id AND x.received_milli <> l.quantity_milli) AS differs
              FROM stock_transfer t
              LEFT JOIN stock_transfer_receipt r ON r.tenant_id = t.tenant_id AND r.transfer_id = t.id
            """;

    private final JdbcTemplate jdbc;

    TransferQueries(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    /**
     * Finds one transfer.
     *
     * @param id the transfer
     * @return the transfer, or empty when the business has no such transfer
     */
    @Transactional(readOnly = true)
    public Optional<TransferView> find(UUID id) {
        List<Header> headers = jdbc.query(HEADERS + " WHERE t.id = ?", TransferQueries::header, id);
        return headers.stream().findFirst().map(header -> withLines(List.of(header)).getFirst());
    }

    /**
     * Lists the transfers, newest first, optionally of one state or touching one branch.
     *
     * @param status   one of {@link TransferView#STATUSES}, or {@code null} for every state
     * @param branchId a branch the transfer leaves or reaches, or {@code null} for every branch
     * @return up to {@link #MAX_ROWS} transfers
     * @throws InvalidBranchException if the state is unknown
     */
    @Transactional(readOnly = true)
    public List<TransferView> list(String status, UUID branchId) {
        if (status != null && !TransferView.STATUSES.contains(status)) {
            throw new InvalidBranchException("status must be one of " + String.join(", ", TransferView.STATUSES));
        }
        List<Header> headers = jdbc.query(HEADERS + """
                 WHERE (CAST(? AS uuid) IS NULL OR t.source_branch_id = CAST(? AS uuid) OR t.destination_branch_id = CAST(? AS uuid))
                 ORDER BY t.sent_at DESC, t.id DESC
                """, TransferQueries::header, branchId, branchId, branchId);
        List<Header> filtered = headers.stream().filter(header -> status == null || header.status().equals(status)).limit(MAX_ROWS).toList();
        return filtered.isEmpty() ? List.of() : withLines(filtered);
    }

    private record Header(UUID id, UUID source, UUID destination, UUID sentBy, Timestamp sentAt, String note, UUID receivedBy,
                          Timestamp receivedAt, String receivedNote, boolean received, boolean differs) {

        String status() {
            if (!received) {
                return TransferView.SENT;
            }
            return differs ? TransferView.RECEIVED_WITH_DIFFERENCES : TransferView.RECEIVED;
        }
    }

    private static Header header(ResultSet rs, int row) throws SQLException {
        return new Header(rs.getObject("id", UUID.class), rs.getObject("source_branch_id", UUID.class),
                rs.getObject("destination_branch_id", UUID.class), rs.getObject("sent_by", UUID.class), rs.getTimestamp("sent_at"),
                rs.getString("note"), rs.getObject("received_by", UUID.class), rs.getTimestamp("received_at"),
                rs.getString("received_note"), rs.getBoolean("received"), rs.getBoolean("differs"));
    }

    private List<TransferView> withLines(List<Header> headers) {
        // A text array literal travels as one parameter whatever the driver does with Java arrays.
        String ids = headers.stream().map(header -> header.id().toString()).collect(java.util.stream.Collectors.joining(",", "{", "}"));
        Map<UUID, List<TransferView.LotTake>> lots = new LinkedHashMap<>();
        jdbc.query("""
                SELECT m.source_id, l.id, l.code, l.expires_on, -m.quantity_milli AS quantity_milli
                  FROM stock_lot_movement m JOIN stock_lot l ON l.tenant_id = m.tenant_id AND l.id = m.lot_id
                 WHERE m.source = 'transfer_sent'
                   AND m.source_id IN (SELECT id FROM stock_transfer_line WHERE transfer_id = ANY (CAST(? AS uuid[])))
                 ORDER BY l.code
                """, rs -> {
            Date expires = rs.getDate("expires_on");
            lots.computeIfAbsent(rs.getObject("source_id", UUID.class), key -> new ArrayList<>())
                    .add(new TransferView.LotTake(rs.getObject("id", UUID.class), rs.getString("code"),
                            expires == null ? null : expires.toLocalDate(), rs.getLong("quantity_milli")));
        }, ids);
        Map<UUID, List<String>> serials = new LinkedHashMap<>();
        jdbc.query("""
                SELECT m.source_id, s.serial_number
                  FROM serial_movement m JOIN product_serial s ON s.tenant_id = m.tenant_id AND s.id = m.serial_id
                 WHERE m.source = 'transfer_sent'
                   AND m.source_id IN (SELECT id FROM stock_transfer_line WHERE transfer_id = ANY (CAST(? AS uuid[])))
                 ORDER BY s.serial_number
                """, rs -> {
            serials.computeIfAbsent(rs.getObject("source_id", UUID.class), key -> new ArrayList<>()).add(rs.getString("serial_number"));
        }, ids);
        Map<UUID, List<TransferView.Line>> lines = new LinkedHashMap<>();
        jdbc.query("""
                SELECT l.id, l.transfer_id, l.product_id, p.name, p.unit, l.quantity_milli, x.received_milli
                  FROM stock_transfer_line l
                  LEFT JOIN product p ON p.tenant_id = l.tenant_id AND p.id = l.product_id
                  LEFT JOIN stock_transfer_receipt_line x ON x.tenant_id = l.tenant_id AND x.line_id = l.id
                 WHERE l.transfer_id = ANY (CAST(? AS uuid[]))
                 ORDER BY l.transfer_id, l.position
                """, rs -> {
            UUID lineId = rs.getObject("id", UUID.class);
            lines.computeIfAbsent(rs.getObject("transfer_id", UUID.class), key -> new ArrayList<>())
                    .add(new TransferView.Line(lineId, rs.getObject("product_id", UUID.class), rs.getString("name"), rs.getString("unit"),
                            rs.getLong("quantity_milli"), rs.getObject("received_milli", Long.class),
                            List.copyOf(lots.getOrDefault(lineId, List.of())), List.copyOf(serials.getOrDefault(lineId, List.of()))));
        }, ids);
        return headers.stream().map(header -> new TransferView(header.id(), header.source(), header.destination(), header.sentBy(),
                header.sentAt().toInstant(), header.note(), header.status(), header.receivedBy(),
                header.receivedAt() == null ? null : header.receivedAt().toInstant(), header.receivedNote(),
                List.copyOf(lines.getOrDefault(header.id(), List.of())))).toList();
    }
}
