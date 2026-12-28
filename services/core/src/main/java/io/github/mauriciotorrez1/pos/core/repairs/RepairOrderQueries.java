package io.github.mauriciotorrez1.pos.core.repairs;

import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * Reads the repair orders for the panel (ADR 0167). The state of an order is the target of its last change, or
 * {@code received} while it has none. An order whose customer asked to erase their data keeps its device and its money,
 * but nobody reads the name or the phone of that customer here any more, nor finds the order by them.
 */
@Service
public class RepairOrderQueries {

    /** The name an order shows once its customer was erased, the same placeholder the customers module uses. */
    public static final String ERASED_CUSTOMER = "Cliente borrado";
    static final int MAX_PAGE_SIZE = 100;

    private static final String FROM = """
            FROM repair_order o
            LEFT JOIN repair_photo_erasure e ON e.order_id = o.id
            LEFT JOIN LATERAL (SELECT c.to_status, c.changed_at FROM repair_status_change c WHERE c.order_id = o.id
                               ORDER BY c.step DESC LIMIT 1) last ON true
            """;
    private static final String SUMMARY_COLUMNS = """
            SELECT o.id, o.folio, o.customer_name, o.device, o.received_at, e.erased_at,
                   COALESCE(last.to_status, 'received') AS status, COALESCE(last.changed_at, o.received_at) AS status_at
            """;
    private static final String MATCHES = """
            WHERE (? = '' OR o.folio ILIKE '%' || ? || '%'
                   OR (e.order_id IS NULL AND (o.customer_name ILIKE '%' || ? || '%' OR (? <> '' AND o.customer_phone LIKE '%' || ? || '%'))))
            """;

    private final JdbcTemplate jdbc;

    RepairOrderQueries(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    /**
     * One order in a list.
     *
     * @param id            the order
     * @param folio         its folio
     * @param customerName  the name of the customer, or the placeholder once erased
     * @param device        what was received
     * @param status        the current state
     * @param statusAt      when it reached that state
     * @param receivedAt    when the device was received
     * @param customerErased whether its customer asked to erase their data
     */
    public record OrderSummary(UUID id, String folio, String customerName, String device, String status, Instant statusAt,
            Instant receivedAt, boolean customerErased) {
    }

    /**
     * One page of a search.
     *
     * @param items the orders, newest first
     * @param page  the page, from 0
     * @param size  the size of a page
     * @param total how many orders match in all
     */
    public record OrderPage(List<OrderSummary> items, int page, int size, long total) {
    }

    /**
     * A whole order.
     *
     * @param id             the order
     * @param folio          its folio
     * @param customerName   the name of the customer, or the placeholder once erased
     * @param customerPhone  the phone of the customer, or {@code null} once erased
     * @param device         what was received
     * @param serialNumber   its serial number, or {@code null}
     * @param accessories    what came with it, or {@code null}
     * @param reportedFault  what the customer said fails
     * @param condition      how it looked when received, or {@code null}
     * @param estimateCents  the last estimate in cents, or {@code null}
     * @param depositCents   the deposit in cents
     * @param status         the current state
     * @param statusAt       when it reached that state
     * @param receivedAt     when the device was received
     * @param customerErased whether its customer asked to erase their data
     */
    public record OrderDetail(UUID id, String folio, String customerName, String customerPhone, String device,
            String serialNumber, String accessories, String reportedFault, String condition, Long estimateCents,
            long depositCents, String status, Instant statusAt, Instant receivedAt, boolean customerErased) {
    }

    /**
     * Searches by folio, by the name of the customer or by the digits of their phone, newest first.
     *
     * @param query what was typed; empty lists every order
     * @param page  the page, from 0
     * @param size  orders per page, from 1 to {@value #MAX_PAGE_SIZE}
     * @return the page
     * @throws IllegalArgumentException if the page or the size is out of range
     */
    @Transactional(readOnly = true)
    public OrderPage search(String query, int page, int size) {
        if (page < 0 || size < 1 || size > MAX_PAGE_SIZE) {
            throw new IllegalArgumentException("page must be at least 0 and size between 1 and " + MAX_PAGE_SIZE);
        }
        String text = query == null ? "" : query.strip();
        String escaped = text.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_");
        String digits = text.replaceAll("\\D", "");
        Object[] filter = {escaped, escaped, escaped, digits, digits};
        Long total = jdbc.queryForObject("SELECT count(*) " + FROM + MATCHES, Long.class, filter);
        List<Object> arguments = new ArrayList<>(List.of(filter));
        arguments.add(size);
        arguments.add((long) page * size);
        List<OrderSummary> items = jdbc.query(SUMMARY_COLUMNS + FROM + MATCHES + " ORDER BY o.received_at DESC, o.id DESC LIMIT ? OFFSET ?",
                (row, index) -> summary(row), arguments.toArray());
        return new OrderPage(items, page, size, total == null ? 0 : total);
    }

    /**
     * Reads one order of the current business.
     *
     * @param id the order
     * @return the order, or empty if the business has none with that id
     */
    @Transactional(readOnly = true)
    public Optional<OrderDetail> get(UUID id) {
        return jdbc.query("""
                SELECT o.id, o.folio, o.customer_name, o.customer_phone, o.device, o.serial_number, o.accessories, o.reported_fault,
                       o.condition, o.deposit_cents, o.received_at, e.erased_at,
                       COALESCE(last.to_status, 'received') AS status, COALESCE(last.changed_at, o.received_at) AS status_at,
                       COALESCE((SELECT c.estimate_cents FROM repair_status_change c WHERE c.order_id = o.id AND c.estimate_cents IS NOT NULL
                                 ORDER BY c.step DESC LIMIT 1), o.estimate_cents) AS estimate_cents
                """ + FROM + " WHERE o.id = ?", (row, index) -> detail(row), id).stream().findFirst();
    }

    private static OrderSummary summary(ResultSet row) throws SQLException {
        boolean erased = row.getObject("erased_at") != null;
        return new OrderSummary(row.getObject("id", UUID.class), row.getString("folio"),
                erased ? ERASED_CUSTOMER : row.getString("customer_name"), row.getString("device"), row.getString("status"),
                instant(row, "status_at"), instant(row, "received_at"), erased);
    }

    private static OrderDetail detail(ResultSet row) throws SQLException {
        boolean erased = row.getObject("erased_at") != null;
        long estimate = row.getLong("estimate_cents");
        Long estimateCents = row.wasNull() ? null : estimate;
        return new OrderDetail(row.getObject("id", UUID.class), row.getString("folio"),
                erased ? ERASED_CUSTOMER : row.getString("customer_name"), erased ? null : row.getString("customer_phone"),
                row.getString("device"), row.getString("serial_number"), row.getString("accessories"), row.getString("reported_fault"),
                row.getString("condition"), estimateCents, row.getLong("deposit_cents"), row.getString("status"),
                instant(row, "status_at"), instant(row, "received_at"), erased);
    }

    private static Instant instant(ResultSet row, String column) throws SQLException {
        return row.getObject(column, OffsetDateTime.class).toInstant();
    }
}
