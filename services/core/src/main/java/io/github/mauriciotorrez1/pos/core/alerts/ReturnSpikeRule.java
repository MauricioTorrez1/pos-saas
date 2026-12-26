package io.github.mauriciotorrez1.pos.core.alerts;

import java.time.Duration;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

/**
 * A person registered far more returns in the last 7 days than in an ordinary week of the 8 before (ADR 0146). It only
 * judges a person with at least {@value #MIN_BASELINE_SALES} sales in those 8 weeks: someone new has no usual yet.
 */
@Component
class ReturnSpikeRule implements FraudRule {

    static final Duration WINDOW = Duration.ofDays(7);
    static final int BASELINE_WEEKS = 8;
    static final int MIN_BASELINE_SALES = 20;
    /** The fewest returns an 8-week usual is taken to have, so one return after none is not "infinitely" more. */
    static final int BASELINE_FLOOR = 4;

    private final JdbcTemplate jdbc;

    ReturnSpikeRule(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    @Override
    public FraudRuleKind kind() {
        return FraudRuleKind.RETURN_SPIKE;
    }

    @Override
    public boolean enabled(FraudAlertThresholds thresholds) {
        return thresholds.returnSpikeEnabled();
    }

    @Override
    public List<AlertCandidate> find(Context context) {
        Instant windowStart = context.now().minus(WINDOW);
        Instant baselineStart = windowStart.minus(WINDOW.multipliedBy(BASELINE_WEEKS));
        return countsByPerson(context, windowStart, baselineStart).stream()
                .filter(counts -> isUnusual(counts, context.thresholds()))
                .map(counts -> candidate(counts, context, windowStart))
                .toList();
    }

    private List<Counts> countsByPerson(Context context, Instant windowStart, Instant baselineStart) {
        OffsetDateTime from = Periods.sql(baselineStart);
        OffsetDateTime split = Periods.sql(windowStart);
        OffsetDateTime until = Periods.sql(context.now());
        return jdbc.query("""
                WITH returns AS (
                    SELECT r.requested_by AS person, COALESCE(o.occurred_at, r.received_at) AS at
                    FROM sale_return r
                    LEFT JOIN sync_operation o ON o.tenant_id = r.tenant_id AND o.op_id = r.op_id
                    WHERE COALESCE(o.occurred_at, r.received_at) >= ? AND COALESCE(o.occurred_at, r.received_at) < ?)
                SELECT person, count(*) FILTER (WHERE at >= ?) AS recent, count(*) FILTER (WHERE at < ?) AS usual,
                       (SELECT count(*) FROM sale s WHERE s.cashier_id = person AND s.completed_at >= ? AND s.completed_at < ?)
                FROM returns
                GROUP BY person
                ORDER BY person""", (row, index) -> new Counts(row.getObject(1, UUID.class), row.getLong(2),
                row.getLong(3), row.getLong(4)), from, until, split, split, from, split);
    }

    private static boolean isUnusual(Counts counts, FraudAlertThresholds thresholds) {
        if (counts.baselineSales() < MIN_BASELINE_SALES || counts.recent() < thresholds.returnSpikeMinCount()) {
            return false;
        }
        // recent / (usual / 8) >= multiplier / 100, without fractions.
        long usual = Math.max(counts.usual(), BASELINE_FLOOR);
        return counts.recent() * 100L * BASELINE_WEEKS >= (long) thresholds.returnSpikeMultiplierPct() * usual;
    }

    private AlertCandidate candidate(Counts counts, Context context, Instant windowStart) {
        List<EvidenceItem> items = returnsOf(counts.person(), windowStart, context);
        long refunded = items.stream().mapToLong(EvidenceItem::amountCents).sum();
        String name = context.staff().nameOf(counts.person());
        String summary = name + " registró " + AlertText.count(counts.recent(), "devolución", "devoluciones")
                + " en 7 días";
        String explanation = name + " registró " + AlertText.count(counts.recent(), "devolución", "devoluciones")
                + " en los últimos 7 días, por " + AlertText.money(refunded) + " en total. En las 8 semanas anteriores registró "
                + counts.usual() + " (unas " + AlertText.tenths(counts.usual(), BASELINE_WEEKS)
                + " por semana). Revisa si las devoluciones tienen motivo y si el cliente se llevó el dinero.";
        return new AlertCandidate(kind(), counts.person().toString(), Periods.isoWeek(context.now(), context.zone()),
                counts.person(), summary, explanation,
                Map.of("recent", counts.recent(), "usual", counts.usual(), "weeks", BASELINE_WEEKS,
                        "refundedCents", refunded),
                items);
    }

    private List<EvidenceItem> returnsOf(UUID person, Instant windowStart, Context context) {
        return jdbc.query("""
                SELECT r.id, COALESCE(o.occurred_at, r.received_at), r.total_cents, s.folio, r.reason
                FROM sale_return r
                JOIN sale s ON s.tenant_id = r.tenant_id AND s.id = r.sale_id
                LEFT JOIN sync_operation o ON o.tenant_id = r.tenant_id AND o.op_id = r.op_id
                WHERE r.requested_by = ? AND COALESCE(o.occurred_at, r.received_at) >= ?
                  AND COALESCE(o.occurred_at, r.received_at) < ?
                ORDER BY 2, r.id""", (row, index) -> new EvidenceItem("return", row.getObject(1, UUID.class),
                row.getObject(2, OffsetDateTime.class).toInstant(), row.getLong(3),
                "Devolución de la venta folio " + row.getLong(4) + ": " + row.getString(5), null),
                person, Periods.sql(windowStart), Periods.sql(context.now()));
    }

    /** The returns of one person in the window and in the 8 weeks before, and its sales in those 8 weeks. */
    private record Counts(UUID person, long recent, long usual, long baselineSales) {
    }
}
