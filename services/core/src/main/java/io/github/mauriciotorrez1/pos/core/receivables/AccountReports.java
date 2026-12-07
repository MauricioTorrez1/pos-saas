package io.github.mauriciotorrez1.pos.core.receivables;

import java.sql.Date;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Timestamp;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * The reports of the accounts of customers (F2-10, ADR 0091): the aging of balances and the statement of one customer.
 * Payments and refunds pay the oldest charges first (FIFO); what is left of each charge falls in a bucket by the days
 * since it was made. Nothing is stored: both reports add up the ledger, so they always agree with it.
 */
@Service
public class AccountReports {

    /** The days are counted on the calendar of the store, like the business day of a sale. */
    public static final ZoneId STORE_ZONE = ZoneId.of("America/Mexico_City");
    static final int MAX_STATEMENT_DAYS = 366;

    /** What is left of every charge after the payments and refunds of its customer, oldest charges paid first. */
    private static final String OPEN_CHARGES = """
            WITH credits AS (
                SELECT customer_id, sum(amount_cents) AS paid_cents FROM account_entry WHERE kind <> 'charge' GROUP BY customer_id
            ), charges AS (
                SELECT customer_id, amount_cents, occurred_at,
                       sum(amount_cents) OVER (PARTITION BY customer_id ORDER BY occurred_at, id) AS running_cents
                FROM account_entry WHERE kind = 'charge'
            ), open_charges AS (
                SELECT c.customer_id,
                       greatest(0, least(c.amount_cents, c.running_cents - coalesce(p.paid_cents, 0))) AS open_cents,
                       ?::date - (c.occurred_at AT TIME ZONE 'America/Mexico_City')::date AS age_days
                FROM charges c LEFT JOIN credits p USING (customer_id)
            )
            """;

    private final JdbcTemplate jdbc;

    AccountReports(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    /**
     * What a balance owes by age, in cents.
     *
     * @param upTo30Cents  charges of 0 to 30 days
     * @param upTo60Cents  charges of 31 to 60 days
     * @param upTo90Cents  charges of 61 to 90 days
     * @param over90Cents  charges of more than 90 days
     */
    public record Buckets(long upTo30Cents, long upTo60Cents, long upTo90Cents, long over90Cents) {

        /** @return what all the buckets add up to */
        public long totalCents() {
            return upTo30Cents + upTo60Cents + upTo90Cents + over90Cents;
        }

        Buckets plus(Buckets other) {
            return new Buckets(upTo30Cents + other.upTo30Cents, upTo60Cents + other.upTo60Cents, upTo90Cents + other.upTo90Cents,
                    over90Cents + other.over90Cents);
        }
    }

    /**
     * One customer who owes something.
     *
     * @param customerId       the customer
     * @param name             their name
     * @param phone            their phone, to call them
     * @param creditLimitCents their limit
     * @param buckets          what they owe by age
     * @param overLimit        whether they owe more than their limit
     */
    public record AgingRow(UUID customerId, String name, String phone, long creditLimitCents, Buckets buckets, boolean overLimit) {
    }

    /**
     * The aging of every balance on a day.
     *
     * @param asOf   the day the ages are counted to
     * @param rows   the customers who owe, the largest balance first
     * @param totals what they all owe by age
     */
    public record Aging(LocalDate asOf, List<AgingRow> rows, Buckets totals) {
    }

    /**
     * One line of a statement.
     *
     * @param id           the entry
     * @param kind         charge, payment or refund
     * @param occurredAt   when
     * @param saleFolio    the folio of the sale of a charge or a refund
     * @param method       how a payment came in
     * @param reference    the reference of a transfer or the folio of a card
     * @param amountCents  the amount, always positive
     * @param balanceCents what the customer owed after it
     */
    public record StatementLine(UUID id, String kind, Instant occurredAt, Long saleFolio, String method, String reference,
                                long amountCents, long balanceCents) {
    }

    /**
     * The statement of one customer for a period.
     *
     * @param customerId          the customer
     * @param name                their name
     * @param phone               their phone
     * @param creditLimitCents    their limit
     * @param from                the first day
     * @param to                  the last day
     * @param openingBalanceCents what they owed before the first day
     * @param lines               the movements of the period, oldest first
     * @param closingBalanceCents what they owed at the end of the last day
     * @param buckets             what they owe now, by age
     */
    public record Statement(UUID customerId, String name, String phone, long creditLimitCents, LocalDate from, LocalDate to,
                            long openingBalanceCents, List<StatementLine> lines, long closingBalanceCents, Buckets buckets) {
    }

    /**
     * Reads the aging of every balance.
     *
     * @param asOf the day to count the ages to
     * @return the customers who owe something, with the totals
     */
    @Transactional(readOnly = true)
    public Aging aging(LocalDate asOf) {
        List<AgingRow> rows = jdbc.query(OPEN_CHARGES + """
                SELECT o.customer_id, cu.name, cu.phone, coalesce(cu.credit_limit_cents, 0) AS credit_limit_cents,
                       coalesce(sum(o.open_cents) FILTER (WHERE o.age_days <= 30), 0) AS d30,
                       coalesce(sum(o.open_cents) FILTER (WHERE o.age_days BETWEEN 31 AND 60), 0) AS d60,
                       coalesce(sum(o.open_cents) FILTER (WHERE o.age_days BETWEEN 61 AND 90), 0) AS d90,
                       coalesce(sum(o.open_cents) FILTER (WHERE o.age_days > 90), 0) AS over90
                FROM open_charges o LEFT JOIN customer cu ON cu.id = o.customer_id
                GROUP BY o.customer_id, cu.name, cu.phone, cu.credit_limit_cents
                HAVING sum(o.open_cents) > 0
                ORDER BY sum(o.open_cents) DESC, cu.name
                """, AccountReports::agingRow, Date.valueOf(asOf));
        Buckets totals = rows.stream().map(AgingRow::buckets).reduce(new Buckets(0, 0, 0, 0), Buckets::plus);
        return new Aging(asOf, rows, totals);
    }

    /**
     * Reads the statement of a customer.
     *
     * @param customerId the customer
     * @param from       the first day, on the calendar of the store
     * @param to         the last day
     * @param today      the day the ages of what is owed are counted to
     * @return the statement, or empty if the customer does not exist
     * @throws IllegalArgumentException if the period is backwards or longer than a year
     */
    @Transactional(readOnly = true)
    public Optional<Statement> statement(UUID customerId, LocalDate from, LocalDate to, LocalDate today) {
        if (to.isBefore(from) || from.plusDays(MAX_STATEMENT_DAYS).isBefore(to)) {
            throw new IllegalArgumentException("The period of a statement goes forward and lasts at most a year");
        }
        List<Object[]> customer = jdbc.query("SELECT name, phone, credit_limit_cents FROM customer WHERE id = ?",
                (rs, row) -> new Object[] {rs.getString("name"), rs.getString("phone"), rs.getLong("credit_limit_cents")}, customerId);
        if (customer.isEmpty()) {
            return Optional.empty();
        }
        Timestamp start = Timestamp.from(from.atStartOfDay(STORE_ZONE).toInstant());
        Timestamp end = Timestamp.from(to.plusDays(1).atStartOfDay(STORE_ZONE).toInstant());
        Long opening = jdbc.queryForObject("""
                SELECT coalesce(sum(CASE kind WHEN 'charge' THEN amount_cents ELSE -amount_cents END), 0)
                FROM account_entry WHERE customer_id = ? AND occurred_at < ?
                """, Long.class, customerId, start);
        long openingCents = opening == null ? 0 : opening;
        List<StatementLine> lines = jdbc.query("""
                SELECT e.id, e.kind, e.occurred_at, s.folio, e.method, e.reference, e.amount_cents,
                       ? + sum(CASE e.kind WHEN 'charge' THEN e.amount_cents ELSE -e.amount_cents END)
                           OVER (ORDER BY e.occurred_at, e.id) AS balance_cents
                FROM account_entry e LEFT JOIN sale s ON s.id = e.sale_id
                WHERE e.customer_id = ? AND e.occurred_at >= ? AND e.occurred_at < ?
                ORDER BY e.occurred_at, e.id
                """, AccountReports::statementLine, openingCents, customerId, start, end);
        long closing = lines.isEmpty() ? openingCents : lines.getLast().balanceCents();
        Buckets buckets = jdbc.query(OPEN_CHARGES + """
                SELECT coalesce(sum(open_cents) FILTER (WHERE age_days <= 30), 0) AS d30,
                       coalesce(sum(open_cents) FILTER (WHERE age_days BETWEEN 31 AND 60), 0) AS d60,
                       coalesce(sum(open_cents) FILTER (WHERE age_days BETWEEN 61 AND 90), 0) AS d90,
                       coalesce(sum(open_cents) FILTER (WHERE age_days > 90), 0) AS over90
                FROM open_charges WHERE customer_id = ?
                """, (rs, row) -> buckets(rs), Date.valueOf(today), customerId).getFirst();
        Object[] data = customer.getFirst();
        return Optional.of(new Statement(customerId, (String) data[0], (String) data[1], (Long) data[2], from, to, openingCents, lines,
                closing, buckets));
    }

    private static AgingRow agingRow(ResultSet rs, int row) throws SQLException {
        Buckets buckets = buckets(rs);
        long limit = rs.getLong("credit_limit_cents");
        return new AgingRow(rs.getObject("customer_id", UUID.class), rs.getString("name"), rs.getString("phone"), limit, buckets,
                buckets.totalCents() > limit);
    }

    private static Buckets buckets(ResultSet rs) throws SQLException {
        return new Buckets(rs.getLong("d30"), rs.getLong("d60"), rs.getLong("d90"), rs.getLong("over90"));
    }

    private static StatementLine statementLine(ResultSet rs, int row) throws SQLException {
        long folio = rs.getLong("folio");
        Long saleFolio = rs.wasNull() ? null : folio;
        return new StatementLine(rs.getObject("id", UUID.class), rs.getString("kind"), rs.getTimestamp("occurred_at").toInstant(),
                saleFolio, rs.getString("method"), rs.getString("reference"), rs.getLong("amount_cents"), rs.getLong("balance_cents"));
    }
}
