package io.github.mauriciotorrez1.pos.core.invoicing;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.jwt;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;

import io.github.mauriciotorrez1.pos.core.CoreApplication;
import io.github.mauriciotorrez1.pos.core.invoicing.FakeFiscalInvoicing.Mode;
import io.github.mauriciotorrez1.pos.core.invoicing.PaymentComplementDraft.PaidTax;
import io.github.mauriciotorrez1.pos.db.PostgresTestConfiguration;
import io.github.mauriciotorrez1.pos.id.Uuid7;
import java.time.LocalDate;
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
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ObjectNode;

/**
 * Invoices paid later (PPD) and their payment complements (F2-03, RF-058, ADR 0095): real PostgreSQL with row-level
 * security, the real HTTP layer and permissions, and a fake provider. The test sale is $116.00: a $100.00 base at 16 %.
 */
@SpringBootTest(classes = CoreApplication.class, properties = {
        "invoicing.default-sat-product-key=27112700", "invoicing.issuer-zip-code=64000"})
@AutoConfigureMockMvc
@Import({PostgresTestConfiguration.class, PaymentComplementTest.FakeProvider.class})
class PaymentComplementTest {

    private static final JsonMapper JSON = JsonMapper.builder().build();

    @Autowired
    private MockMvc mvc;

    @Autowired
    private FakeFiscalInvoicing provider;

    @Autowired
    @Qualifier("adminJdbc")
    private JdbcTemplate admin;

    private final UUID tenant = Uuid7.next();
    private final UUID otherTenant = Uuid7.next();
    private long folioSequence = 500;

    @BeforeEach
    void seed() {
        provider.reset();
        admin.update("INSERT INTO tenant (id, name) VALUES (?, 'Test business') ON CONFLICT DO NOTHING", tenant);
        admin.update("INSERT INTO tenant (id, name) VALUES (?, 'Other business') ON CONFLICT DO NOTHING", otherTenant);
    }

    @Test
    void anInvoicePaidLaterIsIssuedAsPpdWithPaymentFormToBeDefined() throws Exception {
        UUID sale = seedSale(tenant);
        ObjectNode body = invoiceBody(sale).put("paymentMethod", "PPD");

        MvcResult issued = mvc.perform(post("/invoices").with(token(tenant, "manager")).contentType(MediaType.APPLICATION_JSON)
                .content(body.toString())).andReturn();
        MvcResult wrongForm = mvc.perform(post("/invoices").with(token(tenant, "manager")).contentType(MediaType.APPLICATION_JSON)
                .content(invoiceBody(seedSale(tenant)).put("paymentMethod", "PPD").put("paymentForm", "01").toString())).andReturn();

        assertThat(issued.getResponse().getStatus()).isEqualTo(201);
        assertThat(provider.drafts).singleElement().satisfies(draft -> {
            assertThat(draft.paymentMethod()).isEqualTo("PPD");
            assertThat(draft.paymentForm()).isEqualTo("99");
        });
        assertThat(admin.queryForObject("SELECT payment_method FROM invoice WHERE sale_id = ?", String.class, sale)).isEqualTo("PPD");
        assertThat(wrongForm.getResponse().getStatus()).isEqualTo(422);
        assertThat(wrongForm.getResponse().getContentAsString()).contains("must_be_99_for_ppd");
    }

    @Test
    void oneFullPaymentStampsOneComplementAndLeavesNothingOwed() throws Exception {
        UUID invoice = seedPpdInvoice(tenant);

        MvcResult paid = pay(tenant, "manager", invoice, Uuid7.next(), 11600, "03");

        assertThat(paid.getResponse().getStatus()).isEqualTo(201);
        JsonNode payment = JSON.readTree(paid.getResponse().getContentAsString());
        assertThat(payment.get("status").asString()).isEqualTo("stamped");
        assertThat(payment.get("installment").asInt()).isOne();
        assertThat(payment.get("previousBalanceCents").asLong()).isEqualTo(11600);
        assertThat(provider.payments).singleElement().satisfies(draft -> {
            assertThat(draft.relatedFiscalUuid()).isEqualTo(fiscalUuidOf(invoice));
            assertThat(draft.customerId()).isEqualTo("cus_ppd");
            assertThat(draft.paymentForm()).isEqualTo("03");
            assertThat(draft.taxes()).containsExactly(new PaidTax(1600, 10000));
        });
        assertThat(balance(tenant, invoice)).isZero();
        assertThat(admin.queryForObject("SELECT count(*) FROM audit_log WHERE tenant_id = ? AND action = 'invoice.payment.stamped'",
                Long.class, tenant)).isOne();
        assertThat(problemCode(pay(tenant, "manager", invoice, Uuid7.next(), 100, "01"))).isEqualTo("already_paid");
    }

    @Test
    void severalPartialPaymentsNumberTheirInstallmentsAndNeverPassTheBalance() throws Exception {
        UUID invoice = seedPpdInvoice(tenant);

        pay(tenant, "owner", invoice, Uuid7.next(), 5000, "01");
        MvcResult tooMuch = pay(tenant, "owner", invoice, Uuid7.next(), 7000, "01");
        MvcResult second = pay(tenant, "owner", invoice, Uuid7.next(), 6600, "04");

        assertThat(problemCode(tooMuch)).isEqualTo("exceeds_balance");
        assertThat(second.getResponse().getStatus()).isEqualTo(201);
        assertThat(provider.payments).extracting(PaymentComplementDraft::installment).containsExactly(1, 2);
        assertThat(provider.payments).extracting(PaymentComplementDraft::previousBalanceCents).containsExactly(11600L, 6600L);
        // The VAT of each payment is its share of the base, and the shares add up to the whole base.
        assertThat(provider.payments).extracting(draft -> draft.taxes().get(0).baseCents()).containsExactly(4310L, 5690L);
        assertThat(balance(tenant, invoice)).isZero();
    }

    @Test
    void theSamePaymentSentAgainReturnsTheSameComplementAndALostAnswerIsLookedUpFirst() throws Exception {
        UUID invoice = seedPpdInvoice(tenant);
        UUID paymentId = Uuid7.next();
        provider.mode = Mode.STAMP_THEN_TIME_OUT;

        MvcResult lost = pay(tenant, "owner", invoice, paymentId, 5000, "03");
        provider.mode = Mode.SUCCEED;
        MvcResult retried = pay(tenant, "owner", invoice, paymentId, 5000, "03");
        MvcResult again = pay(tenant, "owner", invoice, paymentId, 5000, "03");
        MvcResult reused = pay(tenant, "owner", invoice, paymentId, 4000, "03");

        assertThat(lost.getResponse().getStatus()).isEqualTo(503);
        assertThat(problemCode(lost)).isEqualTo("outcome_unknown");
        assertThat(retried.getResponse().getStatus()).isEqualTo(201);
        assertThat(again.getResponse().getContentAsString()).isEqualTo(retried.getResponse().getContentAsString());
        assertThat(provider.payments).hasSize(1);
        assertThat(problemCode(reused)).isEqualTo("payment_id_reused");
        assertThat(balance(tenant, invoice)).isEqualTo(6600);
    }

    @Test
    void aRefusedPaymentDoesNotCountAndCanBeSentAgain() throws Exception {
        UUID invoice = seedPpdInvoice(tenant);
        UUID paymentId = Uuid7.next();
        provider.mode = Mode.REJECT;

        MvcResult refused = pay(tenant, "owner", invoice, paymentId, 5000, "03");
        assertThat(balance(tenant, invoice)).isEqualTo(11600);
        provider.mode = Mode.SUCCEED;
        MvcResult sentAgain = pay(tenant, "owner", invoice, paymentId, 5000, "03");

        assertThat(problemCode(refused)).isEqualTo("provider_rejected");
        assertThat(sentAgain.getResponse().getStatus()).isEqualTo(201);
        assertThat(balance(tenant, invoice)).isEqualTo(6600);
    }

    @Test
    void cancellingAComplementMakesItsAmountOwedAgainAndTheInvoiceWaitsForItsComplements() throws Exception {
        UUID invoice = seedPpdInvoice(tenant);
        UUID paymentId = Uuid7.next();
        pay(tenant, "owner", invoice, paymentId, 5000, "03");

        MvcResult invoiceFirst = mvc.perform(post("/invoices/{id}/cancel", invoice).with(token(tenant, "owner"))
                .contentType(MediaType.APPLICATION_JSON).content("{\"motive\":\"02\"}")).andReturn();
        MvcResult byManager = cancelPayment(tenant, "manager", paymentId, "02");
        MvcResult wrongMotive = cancelPayment(tenant, "owner", paymentId, "04");
        MvcResult cancelled = cancelPayment(tenant, "owner", paymentId, "02");
        MvcResult replacement = pay(tenant, "owner", invoice, Uuid7.next(), 5000, "01");

        assertThat(problemCode(invoiceFirst)).isEqualTo("has_payments");
        assertThat(byManager.getResponse().getStatus()).isEqualTo(403);
        assertThat(problemCode(wrongMotive)).isEqualTo("motive_not_allowed");
        assertThat(JSON.readTree(cancelled.getResponse().getContentAsString()).get("cancellationStatus").asString())
                .isEqualTo("accepted");
        assertThat(JSON.readTree(replacement.getResponse().getContentAsString()).get("installment").asInt()).isOne();
        assertThat(balance(tenant, invoice)).isEqualTo(6600);
        JsonNode recent = JSON.readTree(mvc.perform(get("/invoices/payments").with(token(tenant, "manager"))).andReturn()
                .getResponse().getContentAsString());
        assertThat(recent).hasSize(2);
    }

    @Test
    void onlyStampedPpdInvoicesOfTheBusinessTakePaymentsAndOnlyThoseWhoInvoiceMayRegisterThem() throws Exception {
        UUID ppd = seedPpdInvoice(tenant);
        UUID pue = seedInvoice(tenant, "PUE");
        UUID foreign = seedPpdInvoice(otherTenant);

        assertThat(problemCode(pay(tenant, "owner", pue, Uuid7.next(), 100, "01"))).isEqualTo("not_ppd");
        assertThat(pay(tenant, "owner", foreign, Uuid7.next(), 100, "01").getResponse().getStatus()).isEqualTo(404);
        assertThat(pay(tenant, "cashier", ppd, Uuid7.next(), 100, "01").getResponse().getStatus()).isEqualTo(403);
        assertThat(problemCode(pay(tenant, "owner", ppd, Uuid7.next(), 100, "99"))).isEqualTo("payment_form_invalid");
        assertThat(problemCode(pay(tenant, "owner", ppd, Uuid7.next(), 0, "01"))).isEqualTo("amount_not_positive");
        assertThat(problemCode(pay(tenant, "owner", ppd, UUID.randomUUID(), 100, "01"))).isEqualTo("payment_id_required");
        assertThat(provider.payments).isEmpty();
        assertThat(admin.queryForObject("SELECT count(*) FROM invoice_payment WHERE tenant_id = ?", Long.class, tenant)).isZero();
    }

    // --- helpers ----------------------------------------------------------------------------------------------

    private MvcResult pay(UUID business, String role, UUID invoice, UUID paymentId, long amountCents, String paymentForm)
            throws Exception {
        ObjectNode body = JSON.createObjectNode().put("paymentId", paymentId.toString()).put("amountCents", amountCents)
                .put("paymentForm", paymentForm);
        return mvc.perform(post("/invoices/{id}/payments", invoice).with(token(business, role))
                .contentType(MediaType.APPLICATION_JSON).content(body.toString())).andReturn();
    }

    private MvcResult cancelPayment(UUID business, String role, UUID paymentId, String motive) throws Exception {
        return mvc.perform(post("/invoices/payments/{id}/cancel", paymentId).with(token(business, role))
                .contentType(MediaType.APPLICATION_JSON).content("{\"motive\":\"" + motive + "\"}")).andReturn();
    }

    private long balance(UUID business, UUID invoice) throws Exception {
        JsonNode rows = JSON.readTree(mvc.perform(get("/invoices").with(token(business, "owner"))).andReturn()
                .getResponse().getContentAsString());
        for (JsonNode row : rows) {
            if (row.get("id").asString().equals(invoice.toString())) {
                return row.get("balanceCents").asLong();
            }
        }
        throw new AssertionError("The invoice is not listed");
    }

    private static String problemCode(MvcResult result) throws Exception {
        JsonNode problem = JSON.readTree(result.getResponse().getContentAsString());
        return problem.has("code") ? problem.get("code").asString() : problem.toString();
    }

    private String fiscalUuidOf(UUID invoice) {
        return admin.queryForObject("SELECT fiscal_uuid::text FROM invoice WHERE id = ?", String.class, invoice);
    }

    private static ObjectNode invoiceBody(UUID sale) {
        ObjectNode body = JSON.createObjectNode();
        body.put("saleId", sale.toString());
        body.putObject("receiver").put("legalName", "ACME FERRETERIA SA").put("taxId", "ABC010203AB1")
                .put("taxRegime", "601").put("cfdiUse", "G03").put("zipCode", "64000");
        return body;
    }

    private JwtRequestPostProcessor token(UUID business, String role) {
        String subject = role + "-" + business;
        admin.update("INSERT INTO app_user (id, tenant_id, display_name, role, idp_subject) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING",
                Uuid7.next(), business, role, role, subject);
        // aal2: the session passed the second factor, which Supabase Auth requires of an owner (ADR 0118).
        return jwt().jwt(token -> token.subject(subject).claim("tenant_id", business.toString()).claim("aal", "aal2"));
    }

    private UUID seedPpdInvoice(UUID business) {
        return seedInvoice(business, "PPD");
    }

    /** A stamped invoice of a $116.00 sale whose receiver the provider knows. */
    private UUID seedInvoice(UUID business, String paymentMethod) {
        UUID sale = seedSale(business);
        UUID invoice = Uuid7.next();
        UUID fiscalUuid = UUID.randomUUID();
        String providerId = "inv_" + invoice;
        admin.update("""
                INSERT INTO invoice (tenant_id, id, sale_id, status, receiver_tax_id, provider_invoice_id, fiscal_uuid,
                                     total_cents, provider_customer_id, payment_method)
                VALUES (?, ?, ?, 'stamped', 'ABC010203AB1', ?, ?, 11600, 'cus_ppd', ?)""",
                business, invoice, sale, providerId, fiscalUuid, paymentMethod);
        provider.knows(providerId, fiscalUuid);
        return invoice;
    }

    /** A $116.00 sale: one line with a $100.00 base and 16 % VAT. */
    private UUID seedSale(UUID business) {
        UUID sale = Uuid7.next();
        LocalDate day = LocalDate.of(2026, 11, 20);
        admin.update("""
                INSERT INTO sale (tenant_id, id, op_id, register_id, folio, completed_at, business_date, subtotal_cents, tax_cents, total_cents)
                VALUES (?, ?, ?, ?, ?, ?::date + time '12:00', ?, 10000, 1600, 11600)""",
                business, sale, Uuid7.next(), Uuid7.next(), ++folioSequence, day.toString(), day);
        admin.update("""
                INSERT INTO sale_line (tenant_id, id, sale_id, line_number, product_id, product_name, unit, quantity_milli,
                                       unit_price_e4, tax_factor, tax_rate_bp, subtotal_cents, tax_cents, line_total_cents)
                VALUES (?, ?, ?, 1, ?, 'Cable THW', 'piece', 1000, 1160000, 'rate', 1600, 10000, 1600, 11600)""",
                business, Uuid7.next(), sale, Uuid7.next());
        admin.update("INSERT INTO sale_payment (tenant_id, id, sale_id, method, amount_cents) VALUES (?, ?, ?, 'cash', 11600)",
                business, Uuid7.next(), sale);
        return sale;
    }

    /** The fake provider replaces the real client. */
    @TestConfiguration(proxyBeanMethods = false)
    static class FakeProvider {

        @Bean
        @Primary
        FakeFiscalInvoicing fakeFiscalInvoicing() {
            return new FakeFiscalInvoicing();
        }
    }
}
