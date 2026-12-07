package io.github.mauriciotorrez1.pos.core.customers;

import java.time.Instant;
import java.util.List;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * What a customer did with the business, newest first (F2-05): the purchases the registers uploaded, the returns of those
 * purchases and the invoices issued for them. It only reads the books, which never change (ADR 0030).
 */
@Service
public class CustomerHistory {

    private final JdbcTemplate jdbc;
    private final CustomerDirectory directory;

    CustomerHistory(JdbcTemplate jdbc, CustomerDirectory directory) {
        this.jdbc = jdbc;
        this.directory = directory;
    }

    /** The kind of an entry of the history. */
    public enum Kind {
        /** A purchase. */
        SALE,
        /** A return of part of a purchase. */
        RETURN,
        /** An invoice issued for a purchase. */
        INVOICE
    }

    /**
     * One entry of the history.
     *
     * @param kind       what it is
     * @param id         the sale, the return or the invoice
     * @param saleId     the purchase it belongs to
     * @param folio      the folio of the purchase at its register
     * @param at         when it happened
     * @param totalCents the amount in cents: what was paid, refunded or invoiced; {@code null} for an invoice not stamped
     * @param status     the status of an invoice; {@code null} for the others
     */
    public record Entry(Kind kind, UUID id, UUID saleId, long folio, Instant at, Long totalCents, String status) {
    }

    /**
     * One page of the history.
     *
     * @param items          the entries, newest first
     * @param page           the page, from 0
     * @param size           the size of a page
     * @param total          how many entries there are in all
     * @param purchasedCents what the customer bought in all, before returns
     * @param returnedCents  what was refunded to the customer in all
     */
    public record Page(List<Entry> items, int page, int size, long total, long purchasedCents, long returnedCents) {
    }

    private static final String ENTRIES = """
            SELECT 'SALE' AS kind, s.id, s.id AS sale_id, s.folio, s.completed_at AS at, s.total_cents, NULL AS status
              FROM sale s WHERE s.customer_id = ?
            UNION ALL
            SELECT 'RETURN', r.id, s.id, s.folio, r.received_at, r.total_cents, NULL
              FROM sale_return r JOIN sale s ON s.tenant_id = r.tenant_id AND s.id = r.sale_id WHERE s.customer_id = ?
            UNION ALL
            SELECT 'INVOICE', i.id, s.id, s.folio, i.created_at, i.total_cents, i.status
              FROM invoice i JOIN sale s ON s.tenant_id = i.tenant_id AND s.id = i.sale_id WHERE s.customer_id = ?
            """;

    /**
     * Reads one page of the history of a customer.
     *
     * @param customerId the customer
     * @param page       the page, from 0
     * @param size       the size of a page, from 1 to 100
     * @return the page
     * @throws CustomerNotFoundException if the business has no such customer
     * @throws InvalidCustomerException  if the page or the size is out of range
     */
    @Transactional(readOnly = true)
    public Page of(UUID customerId, int page, int size) {
        if (page < 0 || size < 1 || size > CustomerDirectory.MAX_PAGE_SIZE) {
            throw new InvalidCustomerException(List.of(new CustomerFieldError("page", "out_of_range")));
        }
        directory.get(customerId);
        Long total = jdbc.queryForObject("SELECT count(*) FROM (" + ENTRIES + ") e", Long.class, customerId, customerId, customerId);
        List<Entry> items = jdbc.query("SELECT * FROM (" + ENTRIES + ") e ORDER BY at DESC, id DESC LIMIT ? OFFSET ?",
                (rs, row) -> new Entry(Kind.valueOf(rs.getString("kind")), rs.getObject("id", UUID.class),
                        rs.getObject("sale_id", UUID.class), rs.getLong("folio"), rs.getTimestamp("at").toInstant(),
                        rs.getObject("total_cents", Long.class), rs.getString("status")),
                customerId, customerId, customerId, size, (long) page * size);
        long purchased = sum("SELECT coalesce(sum(total_cents), 0) FROM sale WHERE customer_id = ?", customerId);
        long returned = sum("""
                SELECT coalesce(sum(r.total_cents), 0) FROM sale_return r
                  JOIN sale s ON s.tenant_id = r.tenant_id AND s.id = r.sale_id WHERE s.customer_id = ?
                """, customerId);
        return new Page(items, page, size, total == null ? 0 : total, purchased, returned);
    }

    private long sum(String sql, UUID customerId) {
        Long value = jdbc.queryForObject(sql, Long.class, customerId);
        return value == null ? 0 : value;
    }
}
