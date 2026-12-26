package io.github.mauriciotorrez1.pos.core.accounting;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.jwt;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;

import com.jayway.jsonpath.JsonPath;
import io.github.mauriciotorrez1.pos.core.CoreApplication;
import io.github.mauriciotorrez1.pos.db.PostgresTestConfiguration;
import io.github.mauriciotorrez1.pos.id.Uuid7;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.context.annotation.Import;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.JwtRequestPostProcessor;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;

/**
 * {@code /accounting} over the real HTTP layer, permissions and database (ADR 0150): the entry of a cut with sales, an
 * account sale, a return, a withdrawal, a shortage and the cost of sales; a revision; a collection; a purchase and its
 * payment; the trial balance, income statement, VAT and exports; and the rules the database enforces on the journal.
 */
@SpringBootTest(classes = CoreApplication.class)
@AutoConfigureMockMvc
@Import(PostgresTestConfiguration.class)
class AccountingApiTest {

    private static final OffsetDateTime DAY = OffsetDateTime.of(2026, 12, 20, 18, 0, 0, 0, ZoneOffset.ofHours(-6));
    private static final String FROM_TO = "from=2026-12-01&to=2026-12-31";

    @Autowired
    private MockMvc mvc;

    @Autowired
    @Qualifier("adminJdbc")
    private JdbcTemplate admin;

    private final UUID tenant = Uuid7.next();
    private final UUID otherTenant = Uuid7.next();
    private final UUID staff = Uuid7.next();
    private final UUID register = Uuid7.next();
    private final UUID productTaxed = Uuid7.next();
    private final UUID productExempt = Uuid7.next();

    @BeforeEach
    void seed() {
        for (UUID business : new UUID[] {tenant, otherTenant}) {
            admin.update("INSERT INTO tenant (id, name) VALUES (?, 'Negocio') ON CONFLICT DO NOTHING", business);
        }
        admin.update("INSERT INTO app_user (id, tenant_id, display_name, role) VALUES (?, ?, 'Ana', 'cashier')", staff, tenant);
    }

    @Test
    void onlyTheOwnerReachesTheBooks() throws Exception {
        for (String role : List.of("manager", "cashier")) {
            assertThat(status(mvc.perform(get("/accounting/accounts").with(token(tenant, role))).andReturn())).isEqualTo(403);
            assertThat(status(mvc.perform(post("/accounting/entries/generate").with(token(tenant, role))).andReturn())).isEqualTo(403);
            assertThat(status(mvc.perform(get("/accounting/trial-balance?" + FROM_TO).with(token(tenant, role))).andReturn()))
                    .isEqualTo(403);
        }
        assertThat(status(mvc.perform(get("/accounting/accounts").with(token(tenant, "owner"))).andReturn())).isEqualTo(200);
    }

    @Test
    void aCutBecomesABalancedIncomeEntryWithItsVatSplitAndCostOfSales() throws Exception {
        UUID cut = cutWithSalesReturnWithdrawalAndShortage();

        Map<String, Object> generated = json(mvc.perform(post("/accounting/entries/generate").with(token(tenant, "owner"))).andReturn());
        assertThat(generated).containsEntry("created", 1).containsEntry("failed", 0);

        String entries = body(mvc.perform(get("/accounting/entries?" + FROM_TO).with(token(tenant, "owner"))).andReturn());
        assertThat(JsonPath.<List<Object>>read(entries, "$")).hasSize(1);
        assertThat(JsonPath.<String>read(entries, "$[0].kind")).isEqualTo("income");
        assertThat(JsonPath.<String>read(entries, "$[0].source")).isEqualTo("cash_cut");
        assertThat(JsonPath.<String>read(entries, "$[0].sourceId")).isEqualTo(cut.toString());
        assertThat(JsonPath.<String>read(entries, "$[0].date")).isEqualTo("2026-12-20");
        assertThat(JsonPath.<Integer>read(entries, "$[0].totalCents")).isEqualTo(46_900);
        assertThat(JsonPath.<String>read(entries, "$[0].note")).contains("1 renglón");
        Map<String, long[]> byAccount = sidesByAccount(entries, 0);
        assertThat(byAccount.get("101.01")).containsExactly(13_200, 11_600 + 2_000 + 100);
        assertThat(byAccount.get("105.01")).containsExactly(10_000, 0);
        assertThat(byAccount.get("102.01")).containsExactly(5_000, 0);
        assertThat(byAccount.get("401.01")).containsExactly(0, 20_000);
        assertThat(byAccount.get("401.07")).containsExactly(0, 5_000);
        // 3,200 of VAT, 10,000 of 23,200 paid on account: 1,379 stays uncollected; the return takes 1,600 back.
        assertThat(byAccount.get("208.01")).containsExactly(1_600, 1_821);
        assertThat(byAccount.get("209.01")).containsExactly(0, 1_379);
        assertThat(byAccount.get("402.01")).containsExactly(10_000, 0);
        assertThat(byAccount.get("107.05")).containsExactly(2_000, 0);
        assertThat(byAccount.get("703.21")).containsExactly(100, 0);
        // Two units sold and one returned at 50.00 each.
        assertThat(byAccount.get("501.01")).containsExactly(5_000, 0);
        assertThat(byAccount.get("115.01")).containsExactly(0, 5_000);

        Map<String, Object> again = json(mvc.perform(post("/accounting/entries/generate").with(token(tenant, "owner"))).andReturn());
        assertThat(again).containsEntry("created", 0);
        assertThat(body(mvc.perform(get("/accounting/entries?" + FROM_TO).with(token(otherTenant, "owner"))).andReturn())).isEqualTo("[]");
    }

    @Test
    void aRevisionACollectionAndAPurchaseGetTheirOwnEntries() throws Exception {
        UUID cut = cutWithSalesReturnWithdrawalAndShortage();
        admin.update("""
                INSERT INTO cash_cut_revision (tenant_id, id, op_id, cut_id, kind, counted_cash_cents, counted_card_cents,
                    counted_transfer_cents, previous_cash_cents, previous_card_cents, previous_transfer_cents, reason,
                    revised_by, authorized_by, revised_at)
                VALUES (?, ?, ?, ?, 'correction', 49600, 5000, 0, 49500, 5000, 0, 'Se contó mal un billete', ?, ?, ?)""",
                tenant, Uuid7.next(), Uuid7.next(), cut, staff, staff, DAY.plusHours(1));
        admin.update("""
                INSERT INTO account_entry (tenant_id, id, customer_id, kind, amount_cents, occurred_at, method)
                VALUES (?, ?, ?, 'payment', 5000, ?, 'transfer')""", tenant, Uuid7.next(), Uuid7.next(), DAY.plusHours(2));
        UUID receipt = purchaseOf(10_000, 11_600);
        admin.update("""
                INSERT INTO supplier_payment (tenant_id, id, op_id, register_id, receipt_id, supplier_id, amount_cents, method,
                    paid_by, authorized_by, paid_at)
                SELECT tenant_id, ?, ?, ?, id, supplier_id, 5800, 'transfer', ?, ?, ? FROM purchase_receipt WHERE id = ?""",
                Uuid7.next(), Uuid7.next(), register, staff, staff, DAY.plusHours(3), receipt);

        Map<String, Object> generated = json(mvc.perform(post("/accounting/entries/generate").with(token(tenant, "owner"))).andReturn());
        assertThat(generated).containsEntry("created", 5).containsEntry("failed", 0);

        String entries = body(mvc.perform(get("/accounting/entries?" + FROM_TO).with(token(tenant, "owner"))).andReturn());
        List<String> sources = JsonPath.read(entries, "$[*].source");
        assertThat(sources).containsExactlyInAnyOrder("cash_cut", "cash_cut_revision", "account_payment", "purchase_receipt",
                "supplier_payment");
        int revision = sources.indexOf("cash_cut_revision");
        assertThat(sidesByAccount(entries, revision)).containsEntry("101.01", new long[] {100, 0}).containsEntry("703.21", new long[] {0, 100});
        Map<String, long[]> collection = sidesByAccount(entries, sources.indexOf("account_payment"));
        assertThat(collection.get("102.01")).containsExactly(5_000, 0);
        assertThat(collection.get("105.01")).containsExactly(0, 5_000);
        // Half of what the customers owe was paid, so half of the 1,379 uncollected VAT is now collected.
        assertThat(collection.get("209.01")).containsExactly(690, 0);
        assertThat(collection.get("208.01")).containsExactly(0, 690);
        Map<String, long[]> purchase = sidesByAccount(entries, sources.indexOf("purchase_receipt"));
        assertThat(purchase.get("115.01")).containsExactly(10_000, 0);
        assertThat(purchase.get("119.01")).containsExactly(1_600, 0);
        assertThat(purchase.get("201.01")).containsExactly(0, 11_600);
        Map<String, long[]> payment = sidesByAccount(entries, sources.indexOf("supplier_payment"));
        assertThat(payment.get("201.01")).containsExactly(5_800, 0);
        assertThat(payment.get("102.01")).containsExactly(0, 5_800);
        assertThat(payment.get("118.01")).containsExactly(800, 0);
        assertThat(payment.get("119.01")).containsExactly(0, 800);

        String vat = body(mvc.perform(get("/accounting/vat-summary?" + FROM_TO).with(token(tenant, "owner"))).andReturn());
        assertThat(JsonPath.<Integer>read(vat, "$.collectedCents")).isEqualTo(1_821 - 1_600 + 690);
        assertThat(JsonPath.<Integer>read(vat, "$.uncollectedBalanceCents")).isEqualTo(1_379 - 690);
        assertThat(JsonPath.<Integer>read(vat, "$.creditablePaidCents")).isEqualTo(800);
        assertThat(JsonPath.<Integer>read(vat, "$.creditablePendingCents")).isEqualTo(800);
        assertThat(JsonPath.<Integer>read(vat, "$.payableCents")).isEqualTo(1_821 - 1_600 + 690 - 800);
        assertThat(JsonPath.<Integer>read(vat, "$.bases[0].netCents")).isEqualTo(10_000);
        assertThat(JsonPath.<Integer>read(vat, "$.bases[3].netCents")).isEqualTo(5_000);

        String balance = body(mvc.perform(get("/accounting/trial-balance?" + FROM_TO).with(token(tenant, "owner"))).andReturn());
        assertThat(JsonPath.<Integer>read(balance, "$.debitCents")).isEqualTo(JsonPath.<Integer>read(balance, "$.creditCents"));

        String statement = body(mvc.perform(get("/accounting/income-statement?" + FROM_TO).with(token(tenant, "owner"))).andReturn());
        assertThat(JsonPath.<Integer>read(statement, "$.netSales.cents")).isEqualTo(15_000);
        assertThat(JsonPath.<Integer>read(statement, "$.grossProfit.cents")).isEqualTo(10_000);
        // The shortage of 100 was reversed by the correction.
        assertThat(JsonPath.<Integer>read(statement, "$.profitBeforeTax.cents")).isEqualTo(10_000);
        assertThat(JsonPath.<Integer>read(statement, "$.grossProfit.shareBp")).isEqualTo(6_667);
    }

    @Test
    void theOwnerTypesAnEntryAndReversesItOnce() throws Exception {
        String accounts = body(mvc.perform(get("/accounting/accounts").with(token(tenant, "owner"))).andReturn());
        String cash = idOf(accounts, "101.01");
        String expenses = idOf(accounts, "601.84");
        String summary = idOf(accounts, "601");

        MvcResult unbalanced = postJson("/accounting/entries", entry(expenses, 5000, cash, 4000));
        assertThat(status(unbalanced)).isEqualTo(422);
        assertThat(body(unbalanced)).contains("does not balance");
        assertThat(status(postJson("/accounting/entries", entry(summary, 5000, cash, 5000)))).isEqualTo(422);

        MvcResult recorded = postJson("/accounting/entries", entry(expenses, 5000, cash, 5000));
        assertThat(status(recorded)).isEqualTo(201);
        String id = JsonPath.read(body(recorded), "$.id");
        assertThat(JsonPath.<String>read(body(recorded), "$.source")).isEqualTo("manual");

        MvcResult reversed = postJson("/accounting/entries/" + id + "/reverse", "{\"reason\":\"Se capturó dos veces\"}");
        assertThat(status(reversed)).isEqualTo(201);
        assertThat(JsonPath.<Integer>read(body(reversed), "$.lines[0].creditCents")).isEqualTo(5000);
        assertThat(status(postJson("/accounting/entries/" + id + "/reverse", "{\"reason\":\"Otra vez\"}"))).isEqualTo(409);
        assertThat(admin.queryForObject("SELECT count(*) FROM audit_log WHERE tenant_id = ? AND action LIKE 'journal_entry.%'",
                Integer.class, tenant)).isEqualTo(2);
        assertThat(status(mvc.perform(get("/accounting/entries/" + id).with(token(otherTenant, "owner"))).andReturn())).isEqualTo(404);
    }

    @Test
    void anAccountNeedsAGroupingCodeOfTheSatCatalog() throws Exception {
        assertThat(status(postJson("/accounting/accounts", "{\"number\":\"601.01\",\"name\":\"Renta\",\"satCode\":\"601.99\"}")))
                .isEqualTo(422);
        assertThat(status(postJson("/accounting/accounts", "{\"number\":\"899.10\",\"name\":\"Orden\",\"satCode\":\"899.01\"}")))
                .isEqualTo(422);
        MvcResult created = postJson("/accounting/accounts", "{\"number\":\"601.01\",\"name\":\"Renta del local\",\"satCode\":\"601.45\"}");
        assertThat(status(created)).isEqualTo(201);
        assertThat(JsonPath.<String>read(body(created), "$.type")).isEqualTo("EXPENSE");
        assertThat(JsonPath.<String>read(body(created), "$.nature")).isEqualTo("D");
        assertThat(status(postJson("/accounting/accounts", "{\"number\":\"601.01\",\"name\":\"Otra\",\"satCode\":\"601.45\"}")))
                .isEqualTo(409);
        String accounts = body(mvc.perform(get("/accounting/accounts").with(token(tenant, "owner"))).andReturn());
        MvcResult offCash = mvc.perform(put("/accounting/accounts/" + idOf(accounts, "101.01")).with(token(tenant, "owner"))
                .contentType(MediaType.APPLICATION_JSON).content("{\"name\":\"Caja\",\"active\":false}")).andReturn();
        assertThat(status(offCash)).isEqualTo(422);
    }

    @Test
    void theSatFilesNeedTheRfcAndCarryTheChartAndTheBalance() throws Exception {
        cutWithSalesReturnWithdrawalAndShortage();
        mvc.perform(post("/accounting/entries/generate").with(token(tenant, "owner"))).andReturn();
        assertThat(status(mvc.perform(get("/accounting/export/catalog.xml?month=2026-12").with(token(tenant, "owner"))).andReturn()))
                .isEqualTo(422);
        MvcResult badRfc = mvc.perform(put("/accounting/settings").with(token(tenant, "owner")).contentType(MediaType.APPLICATION_JSON)
                .content("{\"rfc\":\"nope\"}")).andReturn();
        assertThat(status(badRfc)).isEqualTo(422);
        mvc.perform(put("/accounting/settings").with(token(tenant, "owner")).contentType(MediaType.APPLICATION_JSON)
                .content("{\"rfc\":\"tlh010101ab1\"}")).andReturn();

        String catalog = body(mvc.perform(get("/accounting/export/catalog.xml?month=2026-12").with(token(tenant, "owner"))).andReturn());
        assertThat(catalog).contains("Version=\"1.3\" RFC=\"TLH010101AB1\" Mes=\"12\" Anio=\"2026\"")
                .contains("<catalogocuentas:Ctas CodAgrup=\"101\" NumCta=\"101\" Desc=\"Caja\" Nivel=\"1\" Natur=\"D\"/>")
                .contains("CodAgrup=\"101.01\" NumCta=\"101.01\" Desc=\"Caja y efectivo\" SubCtaDe=\"101\" Nivel=\"2\" Natur=\"D\"");
        String balance = body(mvc.perform(get("/accounting/export/trial-balance.xml?month=2026-12").with(token(tenant, "owner"))).andReturn());
        assertThat(balance).contains("TipoEnvio=\"N\"")
                .contains("<BCE:Ctas NumCta=\"401.01\" SaldoIni=\"0.00\" Debe=\"0.00\" Haber=\"200.00\" SaldoFin=\"200.00\"/>");
        assertThat(status(mvc.perform(get("/accounting/export/trial-balance.xml?month=2026-12&kind=C").with(token(tenant, "owner")))
                .andReturn())).isEqualTo(422);

        MvcResult csv = mvc.perform(get("/accounting/export/entries.csv?" + FROM_TO).with(token(tenant, "owner"))).andReturn();
        assertThat(csv.getResponse().getHeader("Content-Disposition")).contains("polizas_2026-12-01_2026-12-31.csv");
        assertThat(csv.getResponse().getContentAsString(java.nio.charset.StandardCharsets.UTF_8))
                .startsWith("\uFEFFpoliza,fecha,tipo").contains("401.01").contains(",200.00,");
        assertThat(status(mvc.perform(get("/accounting/trial-balance?from=2026-12-31&to=2026-12-01").with(token(tenant, "owner")))
                .andReturn())).isEqualTo(422);
    }

    @Test
    void theDatabaseRefusesAnUnbalancedOrEditedEntry() {
        UUID account = Uuid7.next();
        admin.update("INSERT INTO ledger_account (tenant_id, id, number, name, sat_code, level, type, nature) "
                + "VALUES (?, ?, '101', 'Caja', '101', 1, 'asset', 'D')", tenant, account);
        UUID leaf = Uuid7.next();
        admin.update("INSERT INTO ledger_account (tenant_id, id, number, name, sat_code, level, parent_id, type, nature) "
                + "VALUES (?, ?, '101.01', 'Caja y efectivo', '101.01', 2, ?, 'asset', 'D')", tenant, leaf, account);
        // The admin connection commits each statement, so a lone line is checked at once and refused.
        UUID entry = Uuid7.next();
        admin.update("INSERT INTO journal_entry (tenant_id, id, number, entry_date, kind, source_type, description) "
                + "VALUES (?, ?, 1, '2026-12-20', 'journal', 'manual', 'Prueba')", tenant, entry);
        assertThatThrownBy(() -> admin.update("INSERT INTO journal_line (tenant_id, entry_id, line_number, account_id, debit_cents, "
                + "credit_cents, description) VALUES (?, ?, 1, ?, 100, 0, 'Solo cargo')", tenant, entry, leaf))
                .hasMessageContaining("does not balance");
        UUID balanced = Uuid7.next();
        admin.update("INSERT INTO journal_entry (tenant_id, id, number, entry_date, kind, source_type, description) "
                + "VALUES (?, ?, 2, '2026-12-20', 'journal', 'manual', 'Prueba')", tenant, balanced);
        admin.update("INSERT INTO journal_line (tenant_id, entry_id, line_number, account_id, debit_cents, credit_cents, description) "
                + "VALUES (?, ?, 1, ?, 100, 0, 'Cargo'), (?, ?, 2, ?, 0, 100, 'Abono')", tenant, balanced, leaf, tenant, balanced, leaf);
        assertThatThrownBy(() -> admin.update("UPDATE journal_line SET debit_cents = 200 WHERE entry_id = ?", balanced))
                .hasMessageContaining("append-only");
        assertThatThrownBy(() -> admin.update("DELETE FROM journal_entry WHERE id = ?", balanced)).hasMessageContaining("append-only");
        assertThat(admin.queryForList("""
                SELECT relrowsecurity AND relforcerowsecurity FROM pg_class
                WHERE relname IN ('ledger_account', 'journal_entry', 'journal_line', 'accounting_setting')""", Boolean.class))
                .containsExactly(true, true, true, true);
    }

    // --- helpers ----------------------------------------------------------------------------------------------

    /**
     * A session of 2026-12-20 with a float of 500.00: a sale of 2 taxed units (232.00, 132.00 in cash and 100.00 on the
     * customer's account), an exempt sale of 50.00 by card, the return of one taxed unit (116.00 in cash), a withdrawal of
     * 20.00 and a count 1.00 short. The taxed product cost 50.00 a unit; the exempt one has no cost.
     */
    private UUID cutWithSalesReturnWithdrawalAndShortage() {
        admin.update("""
                INSERT INTO stock_receipt (tenant_id, id, op_id, product_id, source, quantity_milli, unit_cost_e6, occurred_at)
                VALUES (?, ?, ?, ?, 'purchase', 10000, 50000000, ?)""", tenant, Uuid7.next(), Uuid7.next(), productTaxed, DAY.minusDays(5));
        UUID session = Uuid7.next();
        admin.update("""
                INSERT INTO cash_session (tenant_id, id, op_id, register_id, opened_by, opening_float_cents, opened_at, business_date)
                VALUES (?, ?, ?, ?, ?, 50000, ?, '2026-12-20')""", tenant, session, Uuid7.next(), register, staff, DAY.minusHours(10));
        UUID taxedSale = sale(session, 1, 20_000, 3_200);
        UUID taxedLine = line(taxedSale, productTaxed, 2000, "rate", 1600, 20_000, 3_200);
        payment(taxedSale, "cash", 13_200);
        payment(taxedSale, "account", 10_000);
        UUID exemptSale = sale(session, 2, 5_000, 0);
        line(exemptSale, productExempt, 1000, "exempt", 0, 5_000, 0);
        payment(exemptSale, "card", 5_000);
        UUID saleReturn = Uuid7.next();
        UUID returnOp = Uuid7.next();
        admin.update("""
                INSERT INTO sync_operation (tenant_id, op_id, register_id, type, occurred_at, status, raw_operation)
                VALUES (?, ?, ?, 'sale.returned', ?, 'accepted', '{}'::jsonb)""", tenant, returnOp, register, DAY.minusHours(1));
        admin.update("""
                INSERT INTO sale_return (tenant_id, id, op_id, sale_id, cash_session_id, requested_by, authorized_by, reason, total_cents)
                VALUES (?, ?, ?, ?, ?, ?, ?, 'No le quedó', 11600)""", tenant, saleReturn, returnOp, taxedSale, session, staff, staff);
        admin.update("""
                INSERT INTO sale_return_line (tenant_id, id, return_id, sale_line_id, quantity_milli, refund_cents)
                VALUES (?, ?, ?, ?, 1000, 11600)""", tenant, Uuid7.next(), saleReturn, taxedLine);
        admin.update("""
                INSERT INTO sale_return_refund (tenant_id, id, return_id, method, amount_cents)
                VALUES (?, ?, ?, 'cash', 11600)""", tenant, Uuid7.next(), saleReturn);
        admin.update("""
                INSERT INTO cash_movement (tenant_id, id, op_id, session_id, kind, amount_cents, reason, recorded_by, occurred_at)
                VALUES (?, ?, ?, ?, 'out', 2000, 'Retiro', ?, ?)""", tenant, Uuid7.next(), Uuid7.next(), session, staff, DAY.minusHours(1));
        UUID cut = Uuid7.next();
        admin.update("""
                INSERT INTO cash_cut (tenant_id, id, op_id, session_id, closed_by, expected_cash_cents, expected_card_cents,
                    expected_transfer_cents, counted_cash_cents, counted_card_cents, counted_transfer_cents, denominations, closed_at)
                VALUES (?, ?, ?, ?, ?, 49600, 5000, 0, 49500, 5000, 0, '[]'::jsonb, ?)""", tenant, cut, Uuid7.next(), session, staff, DAY);
        return cut;
    }

    private UUID sale(UUID session, long folio, long subtotal, long tax) {
        UUID id = Uuid7.next();
        admin.update("""
                INSERT INTO sale (tenant_id, id, op_id, register_id, folio, cash_session_id, cashier_id, completed_at,
                    subtotal_cents, tax_cents, total_cents, business_date)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '2026-12-20')""", tenant, id, Uuid7.next(), register, folio, session, staff,
                DAY.minusHours(3), subtotal, tax, subtotal + tax);
        return id;
    }

    private UUID line(UUID sale, UUID product, long quantityMilli, String factor, int rateBp, long subtotal, long tax) {
        UUID id = Uuid7.next();
        admin.update("""
                INSERT INTO sale_line (tenant_id, id, sale_id, line_number, product_id, product_name, unit, quantity_milli,
                    unit_price_e4, tax_factor, tax_rate_bp, subtotal_cents, tax_cents, line_total_cents)
                VALUES (?, ?, ?, 1, ?, 'Producto', 'piece', ?, 0, ?, ?, ?, ?, ?)""", tenant, id, sale, product, quantityMilli,
                factor, rateBp, subtotal, tax, subtotal + tax);
        return id;
    }

    private void payment(UUID sale, String method, long cents) {
        admin.update("INSERT INTO sale_payment (tenant_id, id, sale_id, method, amount_cents) VALUES (?, ?, ?, ?, ?)",
                tenant, Uuid7.next(), sale, method, cents);
    }

    /** A received purchase of {@code base} before VAT that leaves {@code payable} owed with VAT. */
    private UUID purchaseOf(long base, long payable) {
        UUID supplier = Uuid7.next();
        admin.update("""
                INSERT INTO supplier (tenant_id, id, name, is_active, revision, saved_by, authorized_by)
                VALUES (?, ?, 'Truper', true, 1, ?, ?)""", tenant, supplier, staff, staff);
        UUID order = Uuid7.next();
        admin.update("""
                INSERT INTO purchase_order (tenant_id, id, op_id, register_id, folio, supplier_id, supplier_name, total_cents,
                    sent_by, authorized_by, sent_at)
                VALUES (?, ?, ?, ?, 1, ?, 'Truper', ?, ?, ?, ?)""", tenant, order, Uuid7.next(), register, supplier, base, staff, staff,
                DAY.minusDays(2));
        UUID receipt = Uuid7.next();
        admin.update("""
                INSERT INTO purchase_receipt (tenant_id, id, op_id, register_id, folio, order_id, supplier_id, total_cents,
                    received_by, authorized_by, received_at)
                VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?)""", tenant, receipt, Uuid7.next(), register, order, supplier, base, staff, staff,
                DAY.minusDays(1));
        admin.update("""
                INSERT INTO supplier_payable (tenant_id, receipt_id, op_id, supplier_id, amount_cents, received_day, due_day)
                VALUES (?, ?, ?, ?, ?, '2026-12-19', '2026-12-30')""", tenant, receipt, Uuid7.next(), supplier, payable);
        return receipt;
    }

    private static String entry(String debitAccount, long debit, String creditAccount, long credit) {
        return "{\"date\":\"2026-12-20\",\"kind\":\"expense\",\"description\":\"Renta de diciembre\",\"lines\":["
                + "{\"accountId\":\"" + debitAccount + "\",\"debitCents\":" + debit + "},"
                + "{\"accountId\":\"" + creditAccount + "\",\"creditCents\":" + credit + "}]}";
    }

    private MvcResult postJson(String path, String json) throws Exception {
        return mvc.perform(post(path).with(token(tenant, "owner")).contentType(MediaType.APPLICATION_JSON).content(json)).andReturn();
    }

    /** Debits and credits of each account number in one entry of a list. */
    private static Map<String, long[]> sidesByAccount(String entries, int index) {
        List<Map<String, Object>> lines = JsonPath.read(entries, "$[" + index + "].lines");
        Map<String, long[]> sides = new java.util.HashMap<>();
        for (Map<String, Object> line : lines) {
            long[] sum = sides.computeIfAbsent((String) line.get("accountNumber"), key -> new long[2]);
            sum[0] += ((Number) line.get("debitCents")).longValue();
            sum[1] += ((Number) line.get("creditCents")).longValue();
        }
        return sides;
    }

    private static String idOf(String accounts, String number) {
        List<String> ids = JsonPath.read(accounts, "$[?(@.number == '" + number + "')].id");
        return ids.get(0);
    }

    private static Map<String, Object> json(MvcResult result) throws Exception {
        return JsonPath.read(body(result), "$");
    }

    private static String body(MvcResult result) throws Exception {
        return result.getResponse().getContentAsString(java.nio.charset.StandardCharsets.UTF_8);
    }

    private static int status(MvcResult result) {
        return result.getResponse().getStatus();
    }

    private JwtRequestPostProcessor token(UUID business, String role) {
        String subject = role + "-" + business;
        admin.update("INSERT INTO app_user (id, tenant_id, display_name, role, idp_subject) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING",
                Uuid7.next(), business, role, role, subject);
        return jwt().jwt(token -> token.subject(subject).claim("tenant_id", business.toString()).claim("aal", "aal2"));
    }
}
