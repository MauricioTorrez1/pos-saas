package io.github.mauriciotorrez1.pos.core.alerts;

import static org.assertj.core.api.Assertions.assertThat;

import io.github.mauriciotorrez1.pos.core.CoreApplication;
import io.github.mauriciotorrez1.pos.core.reporting.EmailSender;
import io.github.mauriciotorrez1.pos.db.PostgresTestConfiguration;
import io.github.mauriciotorrez1.pos.events.RegisterDataReceived;
import io.github.mauriciotorrez1.pos.id.Uuid7;
import io.github.mauriciotorrez1.pos.tenant.TenantContext;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CopyOnWriteArrayList;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Import;
import org.springframework.context.annotation.Primary;
import org.springframework.jdbc.core.JdbcTemplate;

/**
 * The rules of the fraud alerts (ADR 0146) on real PostgreSQL with row-level security: what each one fires on, what it
 * stays quiet about, the minimum data, the deduplication, the daily cap, the e-mail and the isolation between businesses.
 */
@SpringBootTest(classes = CoreApplication.class)
@Import({PostgresTestConfiguration.class, FraudAlertRulesTest.Wiring.class})
class FraudAlertRulesTest {

    /** 12:00 in Mexico City. */
    private static final Instant NOW = Instant.parse("2026-12-20T18:00:00Z");
    private static final List<EmailSender.EmailMessage> SENT = new CopyOnWriteArrayList<>();

    @Autowired
    private FraudAlertEngine engine;

    @Autowired
    private FraudAlertSettings settings;

    @Autowired
    private FraudAlerts alerts;

    @Autowired
    private FraudAlertScheduler scheduler;

    @Autowired
    private ApplicationEventPublisher events;

    @Autowired
    @Qualifier("adminJdbc")
    private JdbcTemplate admin;

    private final UUID tenant = Uuid7.next();
    private final UUID register = Uuid7.next();
    private final UUID owner = Uuid7.next();
    private final UUID manager = Uuid7.next();
    private final UUID ana = Uuid7.next();
    private final UUID beto = Uuid7.next();
    private long folio = 1;

    @BeforeEach
    void seed() {
        SENT.clear();
        admin.update("INSERT INTO tenant (id, name, owner_email) VALUES (?, 'Tlapalería', 'dueno@example.com')", tenant);
        person(owner, "Dueña", "owner");
        person(manager, "Mario", "manager");
        person(ana, "Ana", "cashier");
        person(beto, "Beto", "cashier");
    }

    // --- returns ---------------------------------------------------------------------------------------------------

    @Test
    void aCashierWithFarMoreReturnsThanUsualFiresOnceWithThePlainSpanishReason() {
        UUID usualSale = sales(ana, 30, NOW.minusSeconds(10 * 86_400)).get(0);
        saleReturn(ana, usualSale, NOW.minusSeconds(20 * 86_400), 5_000);
        List<UUID> recentSales = sales(ana, 4, NOW.minusSeconds(3 * 86_400));
        recentSales.forEach(sale -> saleReturn(ana, sale, NOW.minusSeconds(86_400), 25_000));

        List<UUID> stored = evaluate(NOW);

        assertThat(stored).hasSize(1);
        FraudAlert alert = asTenant(() -> alerts.find(stored.get(0)));
        assertThat(alert.rule()).isEqualTo("return_spike");
        assertThat(alert.userId()).isEqualTo(ana);
        assertThat(alert.summary()).isEqualTo("Ana registró 4 devoluciones en 7 días");
        assertThat(alert.explanation()).contains("$1,000.00", "registró 1 (unas 0.1 por semana)");
        assertThat(alert.evidence().get("items")).hasSize(4);
        assertThat(alert.evidence().get("items").get(0).get("kind").asString()).isEqualTo("return");
        assertThat(evaluate(NOW)).as("the same finding is stored once").isEmpty();
        assertThat(evaluate(NOW.plusSeconds(86_400))).as("and the same person waits a cool-down").isEmpty();
        assertThat(count()).isEqualTo(1);
    }

    @Test
    void aCashierWithoutEnoughHistoryOrWithFewReturnsIsNotJudged() {
        List<UUID> fewSales = sales(beto, 5, NOW.minusSeconds(10 * 86_400));
        fewSales.forEach(sale -> saleReturn(beto, sale, NOW.minusSeconds(86_400), 1_000));
        List<UUID> anaSales = sales(ana, 30, NOW.minusSeconds(10 * 86_400));
        saleReturn(ana, anaSales.get(0), NOW.minusSeconds(86_400), 1_000);
        saleReturn(ana, anaSales.get(1), NOW.minusSeconds(86_400), 1_000);

        assertThat(evaluate(NOW)).isEmpty();
    }

    // --- cash cuts -------------------------------------------------------------------------------------------------

    @Test
    void repeatedShortCutsOfOnePersonFireAndACorrectedCutDoesNotCount() {
        for (int day = 20; day < 30; day++) {
            cut(beto, NOW.minusSeconds(day * 86_400L), 100_000, 100_000);
        }
        for (int day = 1; day <= 3; day++) {
            cut(ana, NOW.minusSeconds(day * 86_400L), 100_000, 90_000);
        }
        UUID corrected = null;
        for (int day = 1; day <= 3; day++) {
            corrected = cut(beto, NOW.minusSeconds(day * 86_400L), 100_000, 90_000);
        }
        revise(corrected, 100_000);

        List<UUID> stored = evaluate(NOW);

        assertThat(stored).hasSize(1);
        FraudAlert alert = asTenant(() -> alerts.find(stored.get(0)));
        assertThat(alert.rule()).isEqualTo("cut_shortage");
        assertThat(alert.userId()).isEqualTo(ana);
        assertThat(alert.explanation()).contains("Ana cerró 3 cortes con faltante", "$300.00", "el 0% de los cortes");
        assertThat(alert.evidence().get("items")).hasSize(3);
    }

    @Test
    void shortCutsWaitUntilTheBusinessHasEnoughCutsToCompare() {
        for (int day = 1; day <= 4; day++) {
            cut(ana, NOW.minusSeconds(day * 86_400L), 100_000, 50_000);
        }

        assertThat(evaluate(NOW)).isEmpty();
    }

    // --- price changes ---------------------------------------------------------------------------------------------

    @Test
    void aSteepDropWithoutTheOwnerFiresAndOneTheOwnerAuthorizedOrASmallOneDoesNot() {
        UUID steep = priceChange(ana, manager, 1_000_000, 500_000);
        priceChange(ana, owner, 1_000_000, 100_000);
        priceChange(ana, manager, 1_000_000, 900_000);

        List<UUID> stored = evaluate(NOW);

        assertThat(stored).hasSize(1);
        FraudAlert alert = asTenant(() -> alerts.find(stored.get(0)));
        assertThat(alert.rule()).isEqualTo("price_drop");
        assertThat(alert.explanation()).contains("de $100.00 a $50.00 (50% menos)", "lo autorizó Mario");
        assertThat(alert.evidence().get("items").get(0).get("id").asString()).isEqualTo(steep.toString());
    }

    @Test
    void theDailyCapAndTheOwnerSwitchesAreRespected() {
        priceChange(ana, manager, 1_000_000, 100_000);
        priceChange(beto, manager, 1_000_000, 100_000);
        asTenant(() -> settings.change(new FraudAlertThresholds(true, 3, 300, true, 5_000, 3, true, 30, true, 100, 1, true),
                owner));

        assertThat(evaluate(NOW)).hasSize(1);
        assertThat(evaluate(NOW)).as("the cap of the day is reached").isEmpty();
        assertThat(evaluate(NOW.plusSeconds(86_400))).as("the next day there is room again").hasSize(1);

        UUID other = Uuid7.next();
        admin.update("INSERT INTO tenant (id, name) VALUES (?, 'Otra')", other);
        assertThat(TenantContext.callAs(other, () -> engine.evaluate(NOW))).isEmpty();
    }

    @Test
    void aRuleTheOwnerTurnedOffStaysQuiet() {
        priceChange(ana, manager, 1_000_000, 100_000);
        asTenant(() -> settings.change(new FraudAlertThresholds(true, 3, 300, true, 5_000, 3, false, 30, true, 100, 10, true),
                owner));

        assertThat(evaluate(NOW)).isEmpty();
    }

    // --- unusual hours ---------------------------------------------------------------------------------------------

    @Test
    void aSaleAtAnHourTheBusinessNeverWorksFiresOneAlertForTheDay() {
        usualDaytimeSales(250);
        UUID night = sale(ana, Instant.parse("2026-12-20T09:00:00Z"), 15_000);

        List<UUID> stored = evaluate(NOW);

        assertThat(stored).hasSize(1);
        FraudAlert alert = asTenant(() -> alerts.find(stored.get(0)));
        assertThat(alert.rule()).isEqualTo("off_hours");
        assertThat(alert.summary()).isEqualTo("1 venta fuera del horario habitual el 20 de diciembre");
        assertThat(alert.explanation()).contains("por Ana", "(3 h)", "menos del 1%");
        assertThat(alert.evidence().get("items").get(0).get("id").asString()).isEqualTo(night.toString());
    }

    @Test
    void unusualHoursWaitForEnoughSales() {
        usualDaytimeSales(100);
        sale(ana, Instant.parse("2026-12-20T09:00:00Z"), 15_000);

        assertThat(evaluate(NOW)).isEmpty();
    }

    // --- notification, isolation and scheduling -------------------------------------------------------------------

    @Test
    void newAlertsReachTheOwnerEmailOnceAndAnotherBusinessSeesNone() {
        priceChange(ana, manager, 1_000_000, 100_000);

        evaluate(NOW);
        evaluate(NOW.plusSeconds(60));

        assertThat(SENT).hasSize(1);
        assertThat(SENT.get(0).to()).isEqualTo("dueno@example.com");
        assertThat(SENT.get(0).subject()).startsWith("Alerta en tu negocio: Ana bajó 90% el precio");
        assertThat(SENT.get(0).textBody()).contains("«Alertas»");
        UUID other = Uuid7.next();
        admin.update("INSERT INTO tenant (id, name) VALUES (?, 'Otra')", other);
        assertThat(TenantContext.callAs(other, () -> alerts.list(java.util.Optional.empty()))).isEmpty();
        assertThat(asTenant(() -> alerts.list(java.util.Optional.of("open")))).hasSize(1);
    }

    @Test
    void theOwnerCanKeepTheAlertsInThePanelOnly() {
        priceChange(ana, manager, 1_000_000, 100_000);
        asTenant(() -> settings.change(new FraudAlertThresholds(true, 3, 300, true, 5_000, 3, true, 30, true, 100, 10, false),
                owner));

        assertThat(evaluate(NOW)).hasSize(1);
        assertThat(SENT).isEmpty();
    }

    @Test
    void anUploadPutsTheBusinessInTheNextRound() {
        events.publishEvent(new RegisterDataReceived(tenant));

        assertThat(scheduler.isPending(tenant)).isTrue();
        scheduler.evaluatePending();
        assertThat(scheduler.isPending(tenant)).isFalse();
    }

    // --- helpers ---------------------------------------------------------------------------------------------------

    private List<UUID> evaluate(Instant now) {
        return asTenant(() -> engine.evaluate(now));
    }

    private <T> T asTenant(java.util.function.Supplier<T> action) {
        return TenantContext.callAs(tenant, action);
    }

    private long count() {
        Long rows = admin.queryForObject("SELECT count(*) FROM fraud_alert WHERE tenant_id = ?", Long.class, tenant);
        return rows == null ? 0 : rows;
    }

    private void person(UUID id, String name, String role) {
        admin.update("INSERT INTO app_user (id, tenant_id, display_name, role) VALUES (?, ?, ?, ?)", id, tenant, name, role);
    }

    private static OffsetDateTime at(Instant moment) {
        return OffsetDateTime.ofInstant(moment, ZoneOffset.UTC);
    }

    private UUID sale(UUID cashier, Instant completedAt, long totalCents) {
        UUID id = Uuid7.next();
        admin.update("""
                INSERT INTO sale (tenant_id, id, op_id, register_id, folio, cashier_id, completed_at, subtotal_cents,
                                  tax_cents, total_cents)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?)""", tenant, id, Uuid7.next(), register, folio++, cashier,
                at(completedAt), totalCents, totalCents);
        return id;
    }

    /** Sales one hour apart, ending at {@code last}. */
    private List<UUID> sales(UUID cashier, int count, Instant last) {
        return java.util.stream.IntStream.range(0, count)
                .mapToObj(index -> sale(cashier, last.minusSeconds(index * 3_600L), 10_000))
                .toList();
    }

    /** Sales between 10:00 and 17:00 in Mexico City, on the days before the window of the rule. */
    private void usualDaytimeSales(int count) {
        for (int index = 0; index < count; index++) {
            Instant day = Instant.parse("2026-12-17T16:00:00Z").minusSeconds((index / 8) * 86_400L);
            sale(beto, day.plusSeconds((index % 8) * 3_600L), 10_000);
        }
    }

    private void saleReturn(UUID cashier, UUID sale, Instant receivedAt, long totalCents) {
        admin.update("""
                INSERT INTO sale_return (tenant_id, id, op_id, sale_id, cash_session_id, requested_by, authorized_by,
                                         reason, total_cents, received_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, 'No le quedó', ?, ?)""", tenant, Uuid7.next(), Uuid7.next(), sale,
                Uuid7.next(), cashier, manager, totalCents, at(receivedAt));
    }

    private UUID cut(UUID cashier, Instant closedAt, long expectedCash, long countedCash) {
        UUID session = Uuid7.next();
        admin.update("""
                INSERT INTO cash_session (tenant_id, id, op_id, register_id, opened_by, opening_float_cents, opened_at)
                VALUES (?, ?, ?, ?, ?, 0, ?)""", tenant, session, Uuid7.next(), register, cashier,
                at(closedAt.minusSeconds(28_800)));
        UUID cut = Uuid7.next();
        admin.update("""
                INSERT INTO cash_cut (tenant_id, id, op_id, session_id, closed_by, expected_cash_cents, expected_card_cents,
                                      expected_transfer_cents, counted_cash_cents, counted_card_cents,
                                      counted_transfer_cents, denominations, closed_at)
                VALUES (?, ?, ?, ?, ?, ?, 0, 0, ?, 0, 0, '[]'::jsonb, ?)""", tenant, cut, Uuid7.next(), session, cashier,
                expectedCash, countedCash, at(closedAt));
        return cut;
    }

    private void revise(UUID cut, long countedCash) {
        admin.update("""
                INSERT INTO cash_cut_revision (tenant_id, id, op_id, cut_id, kind, counted_cash_cents, counted_card_cents,
                    counted_transfer_cents, previous_cash_cents, previous_card_cents, previous_transfer_cents, reason,
                    revised_by, authorized_by, revised_at)
                VALUES (?, ?, ?, ?, 'correction', ?, 0, 0, 0, 0, 0, 'Billete olvidado', ?, ?, ?)""", tenant, Uuid7.next(),
                Uuid7.next(), cut, countedCash, owner, owner, at(NOW.minusSeconds(3_600)));
    }

    private UUID priceChange(UUID changedBy, UUID authorizedBy, long previousE4, long newE4) {
        UUID id = Uuid7.next();
        admin.update("""
                INSERT INTO product_price_change (tenant_id, id, op_id, register_id, product_id, previous_unit_price_e4,
                    new_unit_price_e4, changed_by, authorized_by, occurred_at, received_at, discrepancy)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, false)""", tenant, id, Uuid7.next(), register, Uuid7.next(),
                previousE4, newE4, changedBy, authorizedBy, at(NOW.minusSeconds(7_200)), at(NOW.minusSeconds(3_600)));
        return id;
    }

    /** Replaces the e-mail provider with one that keeps what it was asked to send. */
    @TestConfiguration(proxyBeanMethods = false)
    static class Wiring {

        @Bean
        @Primary
        EmailSender recordingEmailSender() {
            return SENT::add;
        }
    }
}
