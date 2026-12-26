package io.github.mauriciotorrez1.pos.core.branches;

import java.time.LocalDate;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * The sales and cuts of each branch and of the whole business over a range of business days (F4-05, ADR 0150). Every
 * amount is in cents. A sale counts on its business day (the last day it was moved to, else the day it was captured
 * for, else its local day in Mexico City, ADR 0076); a cut counts on the business day of its cash session, with the
 * count of its latest revision (ADR 0112).
 */
@Service
public class BranchSummary {

    /** The longest range one answer covers. */
    public static final int MAX_DAYS = 366;

    private static final String SALE_DAY = """
            coalesce((SELECT m.to_date FROM sale_day_move m WHERE m.tenant_id = s.tenant_id AND m.sale_id = s.id
                       ORDER BY m.occurred_at DESC, m.id DESC LIMIT 1),
                     s.business_date, (s.completed_at AT TIME ZONE 'America/Mexico_City')::date)
            """;

    private final JdbcTemplate jdbc;

    BranchSummary(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    /**
     * The figures of one branch, or of the business.
     *
     * @param branchId           the branch, or {@code null} for the whole business
     * @param salesCount         how many sales were completed
     * @param salesCents         what they add up to
     * @param returnsCents       what was refunded for returns of those days
     * @param cutsCount          how many cash cuts were made
     * @param cutDifferenceCents counted minus expected over those cuts; negative means money was missing
     */
    public record Figures(UUID branchId, long salesCount, long salesCents, long returnsCents, long cutsCount,
                          long cutDifferenceCents) {

        Figures plus(Figures other) {
            return new Figures(null, Math.addExact(salesCount, other.salesCount), Math.addExact(salesCents, other.salesCents),
                    Math.addExact(returnsCents, other.returnsCents), Math.addExact(cutsCount, other.cutsCount),
                    Math.addExact(cutDifferenceCents, other.cutDifferenceCents));
        }
    }

    /**
     * The summary of a range.
     *
     * @param from     the first business day
     * @param to       the last business day
     * @param branches the figures of every branch, by code, including those without movements
     * @param total    the figures of the whole business
     */
    public record Summary(LocalDate from, LocalDate to, List<Figures> branches, Figures total) {
    }

    /**
     * Sums the sales, returns and cuts of each branch between two business days, both included.
     *
     * @param from the first day
     * @param to   the last day, not before {@code from} and at most {@link #MAX_DAYS} days after it
     * @return the summary
     * @throws InvalidBranchException if the range is not valid
     */
    @Transactional(readOnly = true)
    public Summary between(LocalDate from, LocalDate to) {
        if (from == null || to == null || to.isBefore(from) || ChronoUnit.DAYS.between(from, to) >= MAX_DAYS) {
            throw new InvalidBranchException("from and to must be business days, from not after to, at most " + MAX_DAYS + " days");
        }
        List<Figures> branches = jdbc.query("""
                WITH sales AS (
                    SELECT r.branch_id, count(*) AS sales_count, sum(s.total_cents) AS sales_cents
                      FROM sale s JOIN register r ON r.tenant_id = s.tenant_id AND r.id = s.register_id
                     WHERE %1$s BETWEEN ? AND ?
                     GROUP BY r.branch_id
                ),
                refunds AS (
                    SELECT r.branch_id, sum(h.total_cents) AS returns_cents
                      FROM sale_return h
                      JOIN cash_session c ON c.tenant_id = h.tenant_id AND c.id = h.cash_session_id
                      JOIN register r ON r.tenant_id = c.tenant_id AND r.id = c.register_id
                     WHERE coalesce(c.business_date, (c.opened_at AT TIME ZONE 'America/Mexico_City')::date) BETWEEN ? AND ?
                     GROUP BY r.branch_id
                ),
                cuts AS (
                    SELECT r.branch_id, count(*) AS cuts_count,
                           sum(coalesce(v.counted_cash_cents, k.counted_cash_cents) + coalesce(v.counted_card_cents, k.counted_card_cents)
                               + coalesce(v.counted_transfer_cents, k.counted_transfer_cents)
                               - k.expected_cash_cents - k.expected_card_cents - k.expected_transfer_cents) AS difference_cents
                      FROM cash_cut k
                      JOIN cash_session c ON c.tenant_id = k.tenant_id AND c.id = k.session_id
                      JOIN register r ON r.tenant_id = c.tenant_id AND r.id = c.register_id
                      LEFT JOIN LATERAL (SELECT x.counted_cash_cents, x.counted_card_cents, x.counted_transfer_cents
                                           FROM cash_cut_revision x WHERE x.tenant_id = k.tenant_id AND x.cut_id = k.id
                                          ORDER BY x.revised_at DESC, x.id DESC LIMIT 1) v ON true
                     WHERE coalesce(c.business_date, (c.opened_at AT TIME ZONE 'America/Mexico_City')::date) BETWEEN ? AND ?
                     GROUP BY r.branch_id
                )
                SELECT b.id, b.code, coalesce(s.sales_count, 0) AS sales_count, coalesce(s.sales_cents, 0) AS sales_cents,
                       coalesce(f.returns_cents, 0) AS returns_cents, coalesce(c.cuts_count, 0) AS cuts_count,
                       coalesce(c.difference_cents, 0) AS difference_cents
                  FROM branch b
                  LEFT JOIN sales s ON s.branch_id = b.id
                  LEFT JOIN refunds f ON f.branch_id = b.id
                  LEFT JOIN cuts c ON c.branch_id = b.id
                 ORDER BY b.code
                """.formatted(SALE_DAY), (rs, row) -> new Figures(rs.getObject("id", UUID.class), rs.getLong("sales_count"),
                rs.getLong("sales_cents"), rs.getLong("returns_cents"), rs.getLong("cuts_count"), rs.getLong("difference_cents")),
                from, to, from, to, from, to);
        Figures total = new Figures(null, 0, 0, 0, 0, 0);
        for (Figures branch : branches) {
            total = total.plus(branch);
        }
        return new Summary(from, to, new ArrayList<>(branches), total);
    }
}
