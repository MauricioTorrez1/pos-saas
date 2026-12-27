package io.github.mauriciotorrez1.pos.core.invoicing;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.jwt;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;

import io.github.mauriciotorrez1.pos.core.CoreApplication;
import io.github.mauriciotorrez1.pos.db.PostgresTestConfiguration;
import io.github.mauriciotorrez1.pos.id.Uuid7;
import io.github.mauriciotorrez1.pos.tenant.TenantContext;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Import;
import org.springframework.context.annotation.Primary;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.JwtRequestPostProcessor;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ObjectNode;

/**
 * The public self-invoicing portal (F2-01, RF-057, ADR 0091): real PostgreSQL with row-level security, the real HTTP
 * layer without any session, and a fake provider.
 */
@SpringBootTest(classes = CoreApplication.class, properties = {
        "invoicing.default-sat-product-key=27112700",
        "self-invoice.proof-of-work-bits=4",
        "self-invoice.secret=test-only-self-invoice-secret-0123456789"})
@AutoConfigureMockMvc
@Import({PostgresTestConfiguration.class, SelfInvoiceTest.FakeProvider.class})
class SelfInvoiceTest {

    private static final JsonMapper JSON = JsonMapper.builder().build();
    private static final String RFC = "ABC010203AB1";
    private static final ZoneId BUSINESS_ZONE = ZoneId.of("America/Mexico_City");

    @Autowired
    private MockMvc mvc;

    @Autowired
    private FakeFiscalInvoicing provider;

    @Autowired
    private JdbcTemplate app;

    @Autowired
    private TransactionTemplate transaction;

    @Autowired
    @Qualifier("adminJdbc")
    private JdbcTemplate admin;

    private final UUID tenant = Uuid7.next();
    private final UUID otherTenant = Uuid7.next();

    @BeforeEach
    void seed() {
        provider.reset();
        admin.update("INSERT INTO tenant (id, name) VALUES (?, 'Tlapaleria de prueba')", tenant);
        admin.update("INSERT INTO tenant (id, name) VALUES (?, 'Otro negocio')", otherTenant);
    }

    @Test
    void theDatabaseComputesTheSameCodeAsTheCore() {
        for (int sale = 0; sale < 50; sale++) {
            UUID id = Uuid7.next();
            assertThat(admin.queryForObject("SELECT self_invoice_code(?)", String.class, id)).isEqualTo(SelfInvoiceCode.of(id));
        }
    }

    @Test
    void aTransactionWithoutBusinessSeesOnlyTheSaleWithTheCodeItAskedFor() {
        UUID mine = seedSale(tenant, today());
        seedSale(tenant, today());
        seedSale(otherTenant, today());

        Long withoutCode = transaction.execute(status -> app.queryForObject("SELECT count(*) FROM sale", Long.class));
        List<UUID> withCode = transaction.execute(status -> {
            app.queryForObject("SELECT set_config('app.self_invoice_code', ?, true)", String.class, SelfInvoiceCode.of(mine));
            return app.queryForList("SELECT id FROM sale", UUID.class);
        });

        assertThat(withoutCode).isZero();
        assertThat(withCode).containsExactly(mine);
    }

    @Test
    void aBuyerFindsTheTicketInvoicesItAndDownloadsBothFiles() throws Exception {
        UUID sale = seedSale(tenant, today());
        String code = SelfInvoiceCode.of(sale);

        MvcResult lookup = lookup(dashed(code).toLowerCase(), 11600);
        assertThat(lookup.getResponse().getStatus()).isEqualTo(200);
        assertThat(lookup.getResponse().getHeader("Cache-Control")).contains("no-store");
        JsonNode ticket = JSON.readTree(lookup.getResponse().getContentAsString());
        assertThat(ticket.get("state").asString()).isEqualTo("AVAILABLE");
        assertThat(ticket.get("businessName").asString()).isEqualTo("Tlapaleria de prueba");
        assertThat(ticket.get("folio").asLong()).isEqualTo(87);

        MvcResult issued = issue(code, 11600, receiver(RFC, "cliente@example.com"));
        assertThat(issued.getResponse().getStatus()).isEqualTo(201);
        JsonNode result = JSON.readTree(issued.getResponse().getContentAsString());
        assertThat(result.get("emailSent").asBoolean()).isTrue();
        assertThat(provider.emails).singleElement().asString().endsWith("-> cliente@example.com");
        assertThat(provider.drafts).singleElement().satisfies(draft ->
                assertThat(draft.lines()).singleElement().satisfies(line -> assertThat(line.satProductKey()).isEqualTo("39121400")));
        assertThat(admin.queryForObject("SELECT count(*) FROM audit_log WHERE tenant_id = ? AND action = 'invoice.self_invoiced'",
                Long.class, tenant)).isEqualTo(1);

        String link = result.get("downloadToken").asString();
        MvcResult pdf = mvc.perform(get("/public/self-invoice/files/pdf").param("link", link)).andReturn();
        assertThat(pdf.getResponse().getStatus()).isEqualTo(200);
        assertThat(pdf.getResponse().getContentType()).isEqualTo("application/pdf");
        assertThat(pdf.getResponse().getHeader("Content-Disposition"))
                .contains("factura-" + result.get("fiscalUuid").asString() + ".pdf");
        MvcResult xml = mvc.perform(get("/public/self-invoice/files/xml").param("link", link)).andReturn();
        assertThat(xml.getResponse().getContentAsString()).startsWith("<cfdi");
    }

    @Test
    void aWrongTotalAndAnUnknownCodeGetTheSameAnswerAndTooManyWrongTotalsLockTheCode() throws Exception {
        UUID sale = seedSale(tenant, today());
        String code = SelfInvoiceCode.of(sale);

        MvcResult unknown = lookup("ZZZZ-ZZZZ-ZZZZ", 11600);
        MvcResult wrongTotal = lookup(code, 11601);
        assertThat(unknown.getResponse().getStatus()).isEqualTo(404);
        assertThat(wrongTotal.getResponse().getContentAsString()).isEqualTo(unknown.getResponse().getContentAsString());

        for (int attempt = 0; attempt < 4; attempt++) {
            lookup(code, 11601);
        }
        assertThat(lookup(code, 11600).getResponse().getStatus()).as("even the right total").isEqualTo(429);
    }

    @Test
    void aRequestWithoutASolvedChallengeOrWithASpentOneIsRefused() throws Exception {
        UUID sale = seedSale(tenant, today());
        ObjectNode body = JSON.createObjectNode().put("code", SelfInvoiceCode.of(sale)).put("totalCents", 11600)
                .put("challenge", "1.4.x.y").put("solution", "1");
        assertThat(post("/public/self-invoice/lookup", body).getResponse().getStatus()).isEqualTo(403);

        ProofOfWork.Challenge challenge = challenge();
        body.put("challenge", challenge.challenge()).put("solution", SelfInvoiceGuardsTest.solve(challenge));
        assertThat(post("/public/self-invoice/lookup", body).getResponse().getStatus()).isEqualTo(200);
        assertThat(post("/public/self-invoice/lookup", body).getResponse().getStatus()).isEqualTo(403);
    }

    @Test
    void theSameBuyerGetsTheSameInvoiceAgainAndAnyoneElseOnlyLearnsItIsInvoiced() throws Exception {
        UUID sale = seedSale(tenant, today());
        String code = SelfInvoiceCode.of(sale);
        JsonNode first = JSON.readTree(issue(code, 11600, receiver(RFC, null)).getResponse().getContentAsString());

        MvcResult again = issue(code, 11600, receiver(RFC, null));
        MvcResult stranger = issue(code, 11600, receiver("XYZ010203AB1", null));

        assertThat(again.getResponse().getStatus()).isEqualTo(201);
        assertThat(JSON.readTree(again.getResponse().getContentAsString()).get("fiscalUuid").asString())
                .isEqualTo(first.get("fiscalUuid").asString());
        assertThat(stranger.getResponse().getStatus()).isEqualTo(409);
        assertThat(stranger.getResponse().getContentAsString()).contains("already_invoiced").doesNotContain(RFC);
        assertThat(provider.drafts).hasSize(1);
        assertThat(JSON.readTree(lookup(code, 11600).getResponse().getContentAsString()).get("state").asString())
                .isEqualTo("ALREADY_INVOICED");
    }

    @Test
    void aSaleOfAnEarlierMonthAndASaleInAGlobalAreNotInvoiced() throws Exception {
        UUID old = seedSale(tenant, today().minusMonths(2));
        UUID inGlobal = seedSale(tenant, today());
        UUID global = Uuid7.next();
        admin.update("""
                INSERT INTO global_invoice (tenant_id, id, periodicity, period_start, period_end, sat_months, sat_year, status,
                                            payment_form, sale_count, expected_total_cents)
                VALUES (?, ?, '01', ?, ?, '10', 2026, 'pending', '01', 1, 11600)""", tenant, global, today(), today());
        admin.update("INSERT INTO global_invoice_sale (tenant_id, global_invoice_id, sale_id, total_cents) VALUES (?, ?, ?, 11600)",
                tenant, global, inGlobal);

        assertThat(issue(SelfInvoiceCode.of(old), 11600, receiver(RFC, null)).getResponse().getContentAsString())
                .contains("out_of_window");
        assertThat(issue(SelfInvoiceCode.of(inGlobal), 11600, receiver(RFC, null)).getResponse().getContentAsString())
                .contains("in_global");
        assertThat(provider.drafts).isEmpty();
    }

    @Test
    void aSaleInAStampedGlobalIsInvoicedOnlyWhenTheBusinessAllowsThePortalToDoIt() throws Exception {
        UUID stampedSale = seedSale(tenant, today());
        UUID stampedGlobal = globalHolding(stampedSale, true);
        UUID pendingSale = seedSale(tenant, today());
        globalHolding(pendingSale, false);

        // The default (store_only) sends the buyer to the store.
        assertThat(JSON.readTree(lookup(SelfInvoiceCode.of(stampedSale), 11600).getResponse().getContentAsString())
                .get("state").asString()).isEqualTo("IN_GLOBAL");
        assertThat(issue(SelfInvoiceCode.of(stampedSale), 11600, receiver(RFC, null)).getResponse().getContentAsString())
                .contains("in_global");
        assertThat(provider.drafts).isEmpty();

        admin.update("INSERT INTO invoicing_setting (tenant_id, sale_in_global_policy) VALUES (?, 'allow')", tenant);

        assertThat(JSON.readTree(lookup(SelfInvoiceCode.of(stampedSale), 11600).getResponse().getContentAsString())
                .get("state").asString()).isEqualTo("AVAILABLE");
        assertThat(issue(SelfInvoiceCode.of(stampedSale), 11600, receiver(RFC, null)).getResponse().getStatus()).isEqualTo(201);
        assertThat(admin.queryForObject("SELECT overlaps_global_invoice_id FROM invoice WHERE sale_id = ?", UUID.class,
                stampedSale)).isEqualTo(stampedGlobal);
        // A global still being stamped refuses whatever the setting.
        assertThat(issue(SelfInvoiceCode.of(pendingSale), 11600, receiver(RFC, null)).getResponse().getContentAsString())
                .contains("in_global");
        assertThat(provider.drafts).hasSize(1);
    }

    @Test
    void invalidFiscalDataOrNoAcceptedPrivacyNoticeSendsNothing() throws Exception {
        UUID sale = seedSale(tenant, today());
        ObjectNode invalid = receiver("NOT-AN-RFC", null);

        MvcResult badRfc = issue(SelfInvoiceCode.of(sale), 11600, invalid);
        ObjectNode withoutNotice = issueBody(SelfInvoiceCode.of(sale), 11600, receiver(RFC, null)).put("privacyNoticeAccepted", false);
        MvcResult noNotice = post("/public/self-invoice", withoutNotice);

        assertThat(badRfc.getResponse().getStatus()).isEqualTo(422);
        assertThat(badRfc.getResponse().getContentAsString()).contains("receiver.taxId");
        assertThat(noNotice.getResponse().getStatus()).isEqualTo(422);
        assertThat(provider.drafts).isEmpty();
    }

    @Test
    void aForgedOrAlteredDownloadLinkDownloadsNothing() throws Exception {
        UUID sale = seedSale(tenant, today());
        String link = JSON.readTree(issue(SelfInvoiceCode.of(sale), 11600, receiver(RFC, null)).getResponse().getContentAsString())
                .get("downloadToken").asString();
        String[] parts = link.split("\\.");
        String otherBusiness = otherTenant + "." + parts[1] + "." + parts[2] + "." + parts[3];

        assertThat(mvc.perform(get("/public/self-invoice/files/pdf").param("link", otherBusiness)).andReturn()
                .getResponse().getStatus()).isEqualTo(404);
        assertThat(mvc.perform(get("/public/self-invoice/files/exe").param("link", link)).andReturn()
                .getResponse().getStatus()).isEqualTo(404);
    }

    @Test
    void aSignedInPersonOfAnotherBusinessUsesThePortalLikeAnyone() throws Exception {
        UUID sale = seedSale(tenant, today());
        String code = SelfInvoiceCode.of(sale);
        JwtRequestPostProcessor stranger = token(otherTenant);

        MvcResult lookup = mvc.perform(withBody("/public/self-invoice/lookup", lookupBody(code, 11600)).with(stranger)).andReturn();
        assertThat(lookup.getResponse().getStatus()).as(lookup.getResponse().getContentAsString()).isEqualTo(200);
        assertThat(JSON.readTree(lookup.getResponse().getContentAsString()).get("businessName").asString())
                .isEqualTo("Tlapaleria de prueba");

        MvcResult issued = mvc.perform(withBody("/public/self-invoice", issueBody(code, 11600, receiver(RFC, null)))
                .with(stranger)).andReturn();
        assertThat(issued.getResponse().getStatus()).as(issued.getResponse().getContentAsString()).isEqualTo(201);

        String link = JSON.readTree(issued.getResponse().getContentAsString()).get("downloadToken").asString();
        MvcResult pdf = mvc.perform(get("/public/self-invoice/files/pdf").param("link", link).with(stranger)).andReturn();
        assertThat(pdf.getResponse().getStatus()).isEqualTo(200);
        assertThat(admin.queryForList("SELECT tenant_id FROM invoice WHERE sale_id = ?", UUID.class, sale)).containsExactly(tenant);
    }

    // --- helpers ----------------------------------------------------------------------------------------------

    private static LocalDate today() {
        return LocalDate.now(BUSINESS_ZONE);
    }

    private static String dashed(String code) {
        return code.substring(0, 4) + "-" + code.substring(4, 8) + "-" + code.substring(8);
    }

    private ProofOfWork.Challenge challenge() throws Exception {
        JsonNode body = JSON.readTree(mvc.perform(get("/public/self-invoice/challenge")).andReturn().getResponse().getContentAsString());
        return new ProofOfWork.Challenge(body.get("challenge").asString(), body.get("bits").asInt());
    }

    private MvcResult lookup(String code, long totalCents) throws Exception {
        return post("/public/self-invoice/lookup", lookupBody(code, totalCents));
    }

    private ObjectNode lookupBody(String code, long totalCents) throws Exception {
        ProofOfWork.Challenge challenge = challenge();
        return JSON.createObjectNode().put("code", code).put("totalCents", totalCents)
                .put("challenge", challenge.challenge()).put("solution", SelfInvoiceGuardsTest.solve(challenge));
    }

    private MvcResult issue(String code, long totalCents, ObjectNode receiver) throws Exception {
        return post("/public/self-invoice", issueBody(code, totalCents, receiver));
    }

    private ObjectNode issueBody(String code, long totalCents, ObjectNode receiver) throws Exception {
        ProofOfWork.Challenge challenge = challenge();
        ObjectNode body = JSON.createObjectNode().put("code", code).put("totalCents", totalCents)
                .put("challenge", challenge.challenge()).put("solution", SelfInvoiceGuardsTest.solve(challenge))
                .put("privacyNoticeAccepted", true);
        body.set("receiver", receiver);
        return body;
    }

    private MvcResult post(String path, ObjectNode body) throws Exception {
        return mvc.perform(withBody(path, body)).andReturn();
    }

    private static org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder withBody(String path, ObjectNode body) {
        return org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post(path)
                .contentType(MediaType.APPLICATION_JSON).content(body.toString());
    }

    /** A signed-in owner of a business, as the panel would send it to any endpoint. */
    private JwtRequestPostProcessor token(UUID business) {
        String subject = "owner-" + business;
        admin.update("INSERT INTO app_user (id, tenant_id, display_name, role, idp_subject) VALUES (?, ?, 'owner', 'owner', ?)"
                + " ON CONFLICT DO NOTHING", Uuid7.next(), business, subject);
        return jwt().jwt(token -> token.subject(subject).claim("tenant_id", business.toString()).claim("aal", "aal2"));
    }

    private static ObjectNode receiver(String taxId, String email) {
        ObjectNode receiver = JSON.createObjectNode().put("legalName", "ACME FERRETERIA SA").put("taxId", taxId)
                .put("taxRegime", "601").put("cfdiUse", "G03").put("zipCode", "64000");
        if (email != null) {
            receiver.put("email", email);
        }
        return receiver;
    }

    /** A sale of 3 meters of cable worth $116.00 with VAT, paid in cash, whose product has its SAT key. */
    /** Puts a sale into a new global invoice of the test business, stamped or still being stamped. */
    private UUID globalHolding(UUID sale, boolean stamped) {
        UUID global = Uuid7.next();
        admin.update("""
                INSERT INTO global_invoice (tenant_id, id, periodicity, period_start, period_end, sat_months, sat_year, status,
                                            payment_form, sale_count, expected_total_cents, fiscal_uuid, provider_invoice_id)
                VALUES (?, ?, ?, ?, ?, '10', 2026, ?, '01', 1, 11600, ?, ?)""", tenant, global,
                // One global per periodicity and period: the stamped one is daily, the pending one weekly.
                stamped ? "01" : "02", today(), today(), stamped ? "stamped" : "pending",
                stamped ? UUID.randomUUID() : null, stamped ? "glob_" + global : null);
        admin.update("INSERT INTO global_invoice_sale (tenant_id, global_invoice_id, sale_id, total_cents) VALUES (?, ?, ?, 11600)",
                tenant, global, sale);
        return global;
    }

    private UUID seedSale(UUID business, LocalDate day) {
        UUID sale = Uuid7.next();
        UUID product = Uuid7.next();
        // Through the application role, so the catalog triggers number the change as they do in production.
        TenantContext.runAs(business, () -> transaction.executeWithoutResult(status -> app.update("""
                INSERT INTO product (id, name, unit, idempotency_key, sat_product_key, sat_unit_key)
                VALUES (?, ?, 'meter', ?, '39121400', 'MTR')""", product, "Cable THW " + product, Uuid7.next())));
        admin.update("""
                INSERT INTO sale (tenant_id, id, op_id, register_id, folio, completed_at, business_date, subtotal_cents, tax_cents, total_cents)
                VALUES (?, ?, ?, ?, 87, now(), ?, 10000, 1600, 11600)""", business, sale, Uuid7.next(), Uuid7.next(), day);
        admin.update("""
                INSERT INTO sale_line (tenant_id, id, sale_id, line_number, product_id, product_name, unit, quantity_milli,
                                       unit_price_e4, tax_factor, tax_rate_bp, subtotal_cents, tax_cents, line_total_cents)
                VALUES (?, ?, ?, 1, ?, 'Cable THW', 'meter', 3000, 386667, 'rate', 1600, 10000, 1600, 11600)""",
                business, Uuid7.next(), sale, product);
        admin.update("INSERT INTO sale_payment (tenant_id, id, sale_id, method, amount_cents) VALUES (?, ?, ?, 'cash', 11600)",
                business, Uuid7.next(), sale);
        return sale;
    }

    @TestConfiguration
    static class FakeProvider {

        @Bean
        @Primary
        FakeFiscalInvoicing fakeFiscalInvoicing() {
            return new FakeFiscalInvoicing();
        }
    }
}
