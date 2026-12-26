package io.github.mauriciotorrez1.pos.core.alerts;

import java.time.Duration;
import java.time.Instant;
import java.time.LocalDate;
import java.time.OffsetDateTime;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.TreeMap;
import java.util.TreeSet;
import java.util.UUID;
import java.util.stream.Collectors;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

/**
 * Sales, returns or cash withdrawals at hours of the day in which the business almost never sells (ADR 0146). The
 * usual hours come from the sales of the 8 weeks before: an hour with less than the chosen share of them is unusual.
 * It waits until those weeks hold {@value #MIN_BASELINE_SALES} sales, and gives one alert per day.
 */
@Component
class OffHoursRule implements FraudRule {

    static final Duration WINDOW = Duration.ofDays(2);
    static final Duration BASELINE = Duration.ofDays(56);
    static final int MIN_BASELINE_SALES = 200;

    private final JdbcTemplate jdbc;

    OffHoursRule(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    @Override
    public FraudRuleKind kind() {
        return FraudRuleKind.OFF_HOURS;
    }

    @Override
    public boolean enabled(FraudAlertThresholds thresholds) {
        return thresholds.offHoursEnabled();
    }

    @Override
    public List<AlertCandidate> find(Context context) {
        Instant windowStart = context.now().minus(WINDOW);
        Set<Integer> unusual = unusualHours(windowStart, context);
        if (unusual.isEmpty()) {
            return List.of();
        }
        Map<LocalDate, List<Event>> byDay = events(windowStart, context).stream()
                .filter(event -> unusual.contains(event.hour()))
                .collect(Collectors.groupingBy(event -> LocalDate.ofInstant(event.item().at(), context.zone()), TreeMap::new,
                        Collectors.toList()));
        List<AlertCandidate> found = new ArrayList<>();
        byDay.forEach((day, events) -> found.add(candidate(day, events, context)));
        return found;
    }

    /** The hours with too small a share of the sales; empty while there are too few sales to tell. */
    private Set<Integer> unusualHours(Instant windowStart, Context context) {
        long[] perHour = new long[24];
        jdbc.query("""
                SELECT extract(hour FROM completed_at AT TIME ZONE ?)::int, count(*)
                FROM sale WHERE completed_at >= ? AND completed_at < ? GROUP BY 1""",
                row -> {
                    perHour[row.getInt(1)] = row.getLong(2);
                }, context.zone().getId(), Periods.sql(windowStart.minus(BASELINE)), Periods.sql(windowStart));
        long total = Arrays.stream(perHour).sum();
        Set<Integer> unusual = new TreeSet<>();
        if (total < MIN_BASELINE_SALES) {
            return unusual;
        }
        for (int hour = 0; hour < 24; hour++) {
            if (perHour[hour] * 10_000 < (long) context.thresholds().offHoursMaxShareBp() * total) {
                unusual.add(hour);
            }
        }
        return unusual;
    }

    private List<Event> events(Instant windowStart, Context context) {
        return jdbc.query("""
                SELECT 'sale', id, completed_at, total_cents, cashier_id, 'Venta folio ' || folio
                FROM sale WHERE completed_at >= ? AND completed_at < ?
                UNION ALL
                SELECT 'return', r.id, COALESCE(o.occurred_at, r.received_at), r.total_cents, r.requested_by,
                       'Devolución: ' || r.reason
                FROM sale_return r LEFT JOIN sync_operation o ON o.tenant_id = r.tenant_id AND o.op_id = r.op_id
                WHERE COALESCE(o.occurred_at, r.received_at) >= ? AND COALESCE(o.occurred_at, r.received_at) < ?
                UNION ALL
                SELECT 'cash_out', id, occurred_at, amount_cents, recorded_by, 'Retiro de efectivo: ' || reason
                FROM cash_movement WHERE kind = 'out' AND occurred_at >= ? AND occurred_at < ?
                ORDER BY 3, 2""", (row, index) -> {
                    Instant at = row.getObject(3, OffsetDateTime.class).toInstant();
                    return new Event(new EvidenceItem(row.getString(1), row.getObject(2, UUID.class), at, row.getLong(4),
                            row.getString(6), null), row.getObject(5, UUID.class), at.atZone(context.zone()).getHour());
                }, Periods.sql(windowStart), Periods.sql(context.now()), Periods.sql(windowStart), Periods.sql(context.now()),
                Periods.sql(windowStart), Periods.sql(context.now()));
    }

    private AlertCandidate candidate(LocalDate day, List<Event> events, Context context) {
        Map<String, Long> byKind = events.stream().collect(Collectors.groupingBy(event -> event.item().kind(),
                LinkedHashMap::new, Collectors.counting()));
        Set<UUID> people = events.stream().map(Event::person).filter(Objects::nonNull).collect(Collectors.toSet());
        UUID person = people.size() == 1 ? people.iterator().next() : null;
        String hours = events.stream().map(event -> event.hour() + " h").distinct().collect(Collectors.joining(", "));
        String what = describe(byKind);
        String who = person == null ? "" : " por " + context.staff().nameOf(person);
        String summary = what + " fuera del horario habitual el " + AlertText.day(day);
        String explanation = "El " + AlertText.day(day) + " se registraron " + what + who + " a horas en que el negocio "
                + "casi nunca vende (" + hours + "). En las 8 semanas anteriores, cada una de esas horas tuvo menos del "
                + percent(context.thresholds().offHoursMaxShareBp()) + " de las ventas. Confirma que alguien autorizado "
                + "estaba en la tienda.";
        return new AlertCandidate(kind(), day.toString(), day.toString(), person, summary, explanation,
                Map.of("events", events.size(), "maxShareBp", context.thresholds().offHoursMaxShareBp()),
                events.stream().map(Event::item).toList());
    }

    private static String describe(Map<String, Long> byKind) {
        List<String> parts = new ArrayList<>();
        byKind.forEach((kind, count) -> parts.add(switch (kind) {
            case "sale" -> AlertText.count(count, "venta", "ventas");
            case "return" -> AlertText.count(count, "devolución", "devoluciones");
            default -> AlertText.count(count, "retiro de efectivo", "retiros de efectivo");
        }));
        if (parts.size() == 1) {
            return parts.get(0);
        }
        return String.join(", ", parts.subList(0, parts.size() - 1)) + " y " + parts.get(parts.size() - 1);
    }

    private static String percent(int basisPoints) {
        return basisPoints % 100 == 0 ? (basisPoints / 100) + "%" : AlertText.tenths(basisPoints, 100) + "%";
    }

    /** A sale, return or withdrawal, with who did it and the hour of the day it happened. */
    private record Event(EvidenceItem item, UUID person, int hour) {
    }
}
