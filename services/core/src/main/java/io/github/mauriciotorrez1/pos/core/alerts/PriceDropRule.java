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
 * A price was cut by at least the chosen percent at a register, and neither the person who changed it nor the one who
 * authorized it is an owner (ADR 0146). It looks at the changes received in the last 3 days, so a register that was
 * offline for a while is still judged when it uploads; each change fires at most once.
 */
@Component
class PriceDropRule implements FraudRule {

    static final Duration WINDOW = Duration.ofDays(3);

    private final JdbcTemplate jdbc;

    PriceDropRule(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    @Override
    public FraudRuleKind kind() {
        return FraudRuleKind.PRICE_DROP;
    }

    @Override
    public boolean enabled(FraudAlertThresholds thresholds) {
        return thresholds.priceDropEnabled();
    }

    @Override
    public List<AlertCandidate> find(Context context) {
        return steepDrops(context).stream()
                .filter(drop -> !context.staff().isOwner(drop.changedBy()) && !context.staff().isOwner(drop.authorizedBy()))
                .map(drop -> candidate(drop, context))
                .toList();
    }

    private List<Drop> steepDrops(Context context) {
        return jdbc.query("""
                SELECT pc.id, pc.product_id, p.name, pc.previous_unit_price_e4, pc.new_unit_price_e4, pc.changed_by,
                       pc.authorized_by, pc.occurred_at
                FROM product_price_change pc
                LEFT JOIN product p ON p.tenant_id = pc.tenant_id AND p.id = pc.product_id
                WHERE pc.received_at >= ? AND pc.received_at < ? AND pc.previous_unit_price_e4 > 0
                  AND (pc.previous_unit_price_e4 - pc.new_unit_price_e4) * 100 >= ? * pc.previous_unit_price_e4
                ORDER BY pc.seq""", (row, index) -> new Drop(row.getObject(1, UUID.class), row.getObject(2, UUID.class),
                row.getString(3), row.getLong(4), row.getLong(5), row.getObject(6, UUID.class),
                row.getObject(7, UUID.class), row.getObject(8, OffsetDateTime.class).toInstant()),
                Periods.sql(context.now().minus(WINDOW)), Periods.sql(context.now()),
                context.thresholds().priceDropMinPct());
    }

    private AlertCandidate candidate(Drop drop, Context context) {
        String product = drop.productName() == null ? "un producto que el catálogo no tiene" : drop.productName();
        String changedBy = context.staff().nameOf(drop.changedBy());
        long dropPct = Math.round((drop.previousE4() - drop.newE4()) * 100.0 / drop.previousE4());
        String summary = changedBy + " bajó " + dropPct + "% el precio de " + product;
        String authorization = drop.authorizedBy().equals(drop.changedBy())
                ? "lo autorizó la misma persona"
                : "lo autorizó " + context.staff().nameOf(drop.authorizedBy());
        String explanation = changedBy + " bajó el precio de " + product + " de " + AlertText.money(cents(drop.previousE4()))
                + " a " + AlertText.money(cents(drop.newE4())) + " (" + dropPct + "% menos) el "
                + AlertText.moment(drop.at(), context.zone()) + ", y " + authorization + ", no el dueño. Una bajada así "
                + "sin el dueño puede ser un error de captura o un precio especial para un conocido.";
        EvidenceItem item = new EvidenceItem("price_change", drop.id(), drop.at(), null,
                product + ": de " + AlertText.money(cents(drop.previousE4())) + " a " + AlertText.money(cents(drop.newE4())),
                drop.productId());
        return new AlertCandidate(kind(), drop.id().toString(), "once", drop.changedBy(), summary, explanation,
                Map.of("dropPct", dropPct, "previousUnitPriceE4", drop.previousE4(), "newUnitPriceE4", drop.newE4()),
                List.of(item));
    }

    /** A price in ten-thousandths of a peso, rounded to cents for display. */
    private static long cents(long e4) {
        return Math.round(e4 / 100.0);
    }

    /** A steep price change. */
    private record Drop(UUID id, UUID productId, String productName, long previousE4, long newE4, UUID changedBy,
                        UUID authorizedBy, Instant at) {
    }
}
