package io.github.mauriciotorrez1.pos.core.alerts;

import java.time.Duration;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

/**
 * The same person closed several cuts short of cash in 14 days, at least twice as often as the business's cuts were
 * short in the 60 days before (ADR 0146). The count of a cut is its latest revision (ADR 0112), so a cut the owner
 * corrected is judged by the corrected count. It waits until the business has {@value #MIN_BASELINE_CUTS} cuts in
 * those 60 days.
 */
@Component
class CutShortageRule implements FraudRule {

    static final Duration WINDOW = Duration.ofDays(14);
    static final Duration BASELINE = Duration.ofDays(60);
    static final int MIN_BASELINE_CUTS = 10;

    /** Every cut closed in a period, with its expected cash and its latest count. */
    private static final String CUTS = """
            SELECT c.id, c.closed_by, c.closed_at, c.expected_cash_cents,
                   COALESCE((SELECT v.counted_cash_cents FROM cash_cut_revision v
                             WHERE v.tenant_id = c.tenant_id AND v.cut_id = c.id
                             ORDER BY v.revised_at DESC, v.id DESC LIMIT 1), c.counted_cash_cents) AS counted
            FROM cash_cut c
            WHERE c.closed_at >= ? AND c.closed_at < ?""";

    private final JdbcTemplate jdbc;

    CutShortageRule(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    @Override
    public FraudRuleKind kind() {
        return FraudRuleKind.CUT_SHORTAGE;
    }

    @Override
    public boolean enabled(FraudAlertThresholds thresholds) {
        return thresholds.cutShortageEnabled();
    }

    @Override
    public List<AlertCandidate> find(Context context) {
        Instant windowStart = context.now().minus(WINDOW);
        long minShortage = context.thresholds().cutShortageMinCents();
        Baseline baseline = baseline(windowStart.minus(BASELINE), windowStart, minShortage);
        if (baseline.cuts() < MIN_BASELINE_CUTS) {
            return List.of();
        }
        List<Cut> recent = cuts(windowStart, context.now());
        return recent.stream().map(Cut::closedBy).distinct().sorted()
                .map(person -> judge(person, recent, baseline, context))
                .flatMap(Optional::stream)
                .toList();
    }

    private Optional<AlertCandidate> judge(UUID person, List<Cut> recent, Baseline baseline, Context context) {
        long minShortage = context.thresholds().cutShortageMinCents();
        List<Cut> own = recent.stream().filter(cut -> cut.closedBy().equals(person)).toList();
        List<Cut> shortOnes = own.stream().filter(cut -> cut.shortage() >= minShortage).toList();
        // The rate of the person (short / own) is at least twice the one of the business (short / cuts).
        boolean often = (long) shortOnes.size() * baseline.cuts() >= 2L * baseline.shortCuts() * own.size();
        if (shortOnes.size() < context.thresholds().cutShortageMinCount() || !often) {
            return Optional.empty();
        }
        return Optional.of(candidate(person, own.size(), shortOnes, baseline, context));
    }

    private AlertCandidate candidate(UUID person, int ownCuts, List<Cut> shortCuts, Baseline baseline, Context context) {
        long missing = shortCuts.stream().mapToLong(Cut::shortage).sum();
        String name = context.staff().nameOf(person);
        long businessPct = Math.round(baseline.shortCuts() * 100.0 / baseline.cuts());
        String summary = name + " cerró " + AlertText.count(shortCuts.size(), "corte", "cortes") + " con faltante en 14 días";
        String explanation = name + " cerró " + AlertText.count(shortCuts.size(), "corte", "cortes")
                + " con faltante de efectivo en los últimos 14 días (de " + AlertText.count(ownCuts, "corte", "cortes")
                + " que cerró), por " + AlertText.money(missing) + " en total. En los 60 días anteriores, el " + businessPct
                + "% de los cortes del negocio tuvo un faltante así. Cuenta la caja con esa persona presente.";
        List<EvidenceItem> items = shortCuts.stream().map(cut -> new EvidenceItem("cut", cut.id(), cut.closedAt(),
                cut.shortage(), "Corte cerrado el " + AlertText.moment(cut.closedAt(), context.zone()) + ": esperaba "
                + AlertText.money(cut.expected()) + " en efectivo y se contaron " + AlertText.money(cut.counted()), null))
                .toList();
        return new AlertCandidate(kind(), person.toString(), Periods.isoWeek(context.now(), context.zone()), person,
                summary, explanation, Map.of("shortCuts", shortCuts.size(), "cuts", ownCuts, "missingCents", missing,
                "businessShortPct", businessPct), items);
    }

    private Baseline baseline(Instant from, Instant until, long minShortage) {
        Baseline baseline = jdbc.queryForObject("SELECT count(*), count(*) FILTER (WHERE expected_cash_cents - counted >= ?) "
                        + "FROM (" + CUTS + ") cuts", (row, index) -> new Baseline(row.getLong(1), row.getLong(2)),
                minShortage, Periods.sql(from), Periods.sql(until));
        return baseline == null ? new Baseline(0, 0) : baseline;
    }

    private List<Cut> cuts(Instant from, Instant until) {
        return jdbc.query(CUTS + " ORDER BY c.closed_at, c.id", (row, index) -> new Cut(row.getObject(1, UUID.class),
                row.getObject(2, UUID.class), row.getObject(3, OffsetDateTime.class).toInstant(), row.getLong(4),
                row.getLong(5)), Periods.sql(from), Periods.sql(until));
    }

    /** How many cuts the business closed in the baseline, and how many of them were short. */
    private record Baseline(long cuts, long shortCuts) {
    }

    /** A cut with its latest count. */
    private record Cut(UUID id, UUID closedBy, Instant closedAt, long expected, long counted) {

        long shortage() {
            return expected - counted;
        }
    }
}
