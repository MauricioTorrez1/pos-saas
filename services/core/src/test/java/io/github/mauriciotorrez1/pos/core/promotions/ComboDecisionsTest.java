package io.github.mauriciotorrez1.pos.core.promotions;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.jwt;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;

import io.github.mauriciotorrez1.pos.core.CoreApplication;
import io.github.mauriciotorrez1.pos.db.PostgresTestConfiguration;
import io.github.mauriciotorrez1.pos.id.Uuid7;
import io.github.mauriciotorrez1.pos.tenant.TenantContext;
import java.time.LocalDate;
import java.time.ZoneId;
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
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ObjectNode;

/**
 * Approving and dismissing suggested combos (F5-08, ADR 0149): real PostgreSQL with row-level security, the HTTP layer
 * and permissions, the margin guard with the catalog's costs, the rule the registers download and the audit log.
 */
@SpringBootTest(classes = CoreApplication.class)
@AutoConfigureMockMvc
@Import(PostgresTestConfiguration.class)
class ComboDecisionsTest {

    private static final JsonMapper JSON = JsonMapper.builder().build();
    private static final String TODAY = LocalDate.now(ZoneId.of("America/Mexico_City")).toString();

    @Autowired
    private MockMvc mvc;

    @Autowired
    private JdbcTemplate app;

    @Autowired
    private TransactionTemplate transaction;

    @Autowired
    @Qualifier("adminJdbc")
    private JdbcTemplate admin;

    private final UUID tenant = Uuid7.next();
    private final UUID otherTenant = Uuid7.next();
    private UUID pipe;
    private UUID tape;

    @BeforeEach
    void seed() {
        for (UUID business : new UUID[] {tenant, otherTenant}) {
            admin.update("INSERT INTO tenant (id, name) VALUES (?, 'Test business') ON CONFLICT DO NOTHING", business);
        }
        // $116.00 with a cost of $60 before VAT and $23.20 with a cost of $10: $139.20 apart, $70 of cost.
        pipe = product(tenant, "Tubo PVC 1/2", 1_160_000, 60_000_000L);
        tape = product(tenant, "Cinta teflón", 232_000, 10_000_000L);
    }

    @Test
    void theQuoteGivesTheRegularPriceTheLowestAllowedAndASuggestion() throws Exception {
        JsonNode quote = quote(tenant, pipe, tape);

        assertThat(quote.get("status").asString()).isEqualTo("ok");
        assertThat(quote.get("regularPriceCents").longValue()).isEqualTo(13_920);
        assertThat(quote.get("costCents").longValue()).isEqualTo(7_000);
        assertThat(quote.get("minMarginBp").intValue()).isEqualTo(1_500);
        long lowest = quote.get("lowestPriceCents").longValue();
        long suggested = quote.get("suggestedPriceCents").longValue();
        assertThat(lowest).isLessThan(13_920);
        assertThat(suggested).isBetween(lowest, 13_919L);
        assertThat(quote.get("items").get(0).get("name").asString()).isNotBlank();
    }

    @Test
    void anApprovedComboBecomesABundleRuleLinkedToItsSuggestion() throws Exception {
        UUID id = Uuid7.next();

        MvcResult approved = approve(tenant, "owner", id, 12_000, pipe, tape);

        assertThat(approved.getResponse().getStatus()).isEqualTo(201);
        JsonNode decision = JSON.readTree(approved.getResponse().getContentAsString());
        assertThat(decision.get("ruleId").asString()).isEqualTo(id.toString());
        assertThat(decision.get("suggestion").get("suggestedOn").asString()).isEqualTo(TODAY);
        assertThat(decision.get("suggestion").get("lift").decimalValue()).isEqualByComparingTo("3.25");
        JsonNode definition = JSON.readTree(admin.queryForObject(
                "SELECT definition::text FROM promotion_rule WHERE id = ?", String.class, id));
        assertThat(definition.get("schemaVersion").intValue()).isEqualTo(2);
        // Names in alphabetical order, whichever of the two ids sorts first.
        assertThat(definition.get("name").asString()).isEqualTo("Combo: Cinta teflón + Tubo PVC 1/2");
        assertThat(definition.get("action").get("type").asString()).isEqualTo("bundle_price");
        assertThat(definition.get("action").get("bundlePriceCents").longValue()).isEqualTo(12_000);
        assertThat(definition.get("condition").get("minQuantityMilli").longValue()).isZero();
        assertThat(admin.queryForList("SELECT action FROM audit_log WHERE entity_id = ? ORDER BY created_at, id", String.class, id))
                .containsExactlyInAnyOrder("promotion.rule.created", "promotion.combo.approved");
        assertThat(admin.queryForObject("SELECT count(*) FROM sync_change WHERE entity_id = ? AND entity_type = 'promotion_rule'",
                Long.class, id)).isEqualTo(1);
    }

    @Test
    void aPriceBelowTheMinimumMarginIsRefusedWithTheLowestAllowedPrice() throws Exception {
        long lowest = quote(tenant, pipe, tape).get("lowestPriceCents").longValue();

        MvcResult below = approve(tenant, "owner", Uuid7.next(), lowest - 1, pipe, tape);
        MvcResult atLimit = approve(tenant, "owner", Uuid7.next(), lowest, pipe, tape);

        assertThat(below.getResponse().getStatus()).isEqualTo(422);
        JsonNode problem = JSON.readTree(below.getResponse().getContentAsString());
        assertThat(problem.get("code").asString()).isEqualTo("below_minimum_margin");
        assertThat(problem.get("lowestPriceCents").longValue()).isEqualTo(lowest);
        assertThat(atLimit.getResponse().getStatus()).isEqualTo(201);
    }

    @Test
    void theOwnersOwnMinimumIsTheOneEnforced() throws Exception {
        admin.update("INSERT INTO pricing_setting (tenant_id, min_margin_bp) VALUES (?, 4000)", tenant);

        MvcResult refused = approve(tenant, "owner", Uuid7.next(), 12_000, pipe, tape);

        // 12000 with VAT is 10345 before it: (10345 - 7000) / 10345 = 32 %, below 40 %.
        assertThat(JSON.readTree(refused.getResponse().getContentAsString()).get("code").asString()).isEqualTo("below_minimum_margin");
        assertThat(quote(tenant, pipe, tape).get("minMarginBp").intValue()).isEqualTo(4_000);
    }

    @Test
    void aProductWithoutCostOrAPriceNotBelowTheRegularOneIsRefused() throws Exception {
        UUID noCost = product(tenant, "Codo PVC", 116_000, null);

        MvcResult unknown = approve(tenant, "owner", Uuid7.next(), 1_000, pipe, noCost);
        MvcResult noDiscount = approve(tenant, "owner", Uuid7.next(), 13_920, pipe, tape);

        JsonNode problem = JSON.readTree(unknown.getResponse().getContentAsString());
        assertThat(problem.get("code").asString()).isEqualTo("unknown_cost");
        assertThat(problem.get("productIds").get(0).asString()).isEqualTo(noCost.toString());
        assertThat(quote(tenant, pipe, noCost).get("status").asString()).isEqualTo("unknown_cost");
        assertThat(JSON.readTree(noDiscount.getResponse().getContentAsString()).get("code").asString()).isEqualTo("no_discount");
        assertThat(admin.queryForObject("SELECT count(*) FROM promotion_rule WHERE tenant_id = ?", Long.class, tenant)).isZero();
    }

    @Test
    void repeatingAnApprovalReturnsTheSameDecisionAndAnotherWithTheSameIdIsAConflict() throws Exception {
        UUID id = Uuid7.next();
        approve(tenant, "owner", id, 12_000, pipe, tape);

        MvcResult repeated = approve(tenant, "owner", id, 12_000, tape, pipe);
        MvcResult other = approve(tenant, "owner", id, 11_000, pipe, tape);
        MvcResult secondApproval = approve(tenant, "owner", Uuid7.next(), 11_000, pipe, tape);

        assertThat(repeated.getResponse().getStatus()).isEqualTo(200);
        assertThat(other.getResponse().getStatus()).isEqualTo(409);
        assertThat(JSON.readTree(secondApproval.getResponse().getContentAsString()).get("code").asString())
                .isEqualTo("combo_already_approved");
        assertThat(admin.queryForObject("SELECT count(*) FROM combo_decision WHERE tenant_id = ?", Long.class, tenant)).isEqualTo(1);
    }

    @Test
    void aRemovedRuleLetsThePairBeApprovedAgain() throws Exception {
        UUID first = Uuid7.next();
        approve(tenant, "owner", first, 12_000, pipe, tape);
        mvc.perform(delete("/promotions/rules/" + first).with(token(tenant, "owner"))).andReturn();

        MvcResult again = approve(tenant, "owner", Uuid7.next(), 11_500, pipe, tape);

        assertThat(again.getResponse().getStatus()).isEqualTo(201);
        JsonNode decisions = decisions(tenant);
        assertThat(decisions).hasSize(2);
        assertThat(decisions.get(1).get("ruleRemoved").booleanValue()).isTrue();
    }

    @Test
    void aDismissedComboIsHiddenForTheChosenDaysAndRepeatingItChangesNothing() throws Exception {
        UUID id = Uuid7.next();

        MvcResult dismissed = dismiss(tenant, "owner", id, 30, pipe, tape);
        MvcResult repeated = dismiss(tenant, "owner", id, 30, pipe, tape);
        MvcResult other = dismiss(tenant, "owner", id, 60, pipe, tape);
        MvcResult tooLong = dismiss(tenant, "owner", Uuid7.next(), 366, pipe, tape);

        assertThat(dismissed.getResponse().getStatus()).isEqualTo(201);
        assertThat(JSON.readTree(dismissed.getResponse().getContentAsString()).get("dismissedUntil").asString())
                .isEqualTo(LocalDate.parse(TODAY).plusDays(29).toString());
        assertThat(repeated.getResponse().getStatus()).isEqualTo(200);
        assertThat(other.getResponse().getStatus()).isEqualTo(409);
        assertThat(JSON.readTree(tooLong.getResponse().getContentAsString()).get("code").asString()).isEqualTo("invalid_days");
        assertThat(admin.queryForList("SELECT action FROM audit_log WHERE entity_id = ?", String.class, id))
                .containsExactly("promotion.combo.dismissed");
    }

    @Test
    void aSuggestionWithoutItsDayOrFromTheFutureIsRefused() throws Exception {
        ObjectNode body = approvalBody(Uuid7.next(), 12_000, pipe, tape);
        ((ObjectNode) body.get("suggestion")).put("suggestedOn", LocalDate.parse(TODAY).plusDays(2).toString());

        MvcResult future = post(tenant, "owner", "/promotions/combos/approvals", body);

        assertThat(JSON.readTree(future.getResponse().getContentAsString()).get("code").asString()).isEqualTo("invalid_suggestion");
        assertThat(JSON.readTree(approve(tenant, "owner", UUID.randomUUID(), 12_000, pipe, tape).getResponse()
                .getContentAsString()).get("code").asString()).isEqualTo("invalid_id");
    }

    @Test
    void onlyTheOwnerDecides() throws Exception {
        for (String role : new String[] {"manager", "cashier"}) {
            assertThat(approve(tenant, role, Uuid7.next(), 12_000, pipe, tape).getResponse().getStatus()).isEqualTo(403);
            assertThat(dismiss(tenant, role, Uuid7.next(), 30, pipe, tape).getResponse().getStatus()).isEqualTo(403);
            assertThat(mvc.perform(get("/promotions/combos/decisions").with(token(tenant, role))).andReturn().getResponse()
                    .getStatus()).isEqualTo(403);
            assertThat(mvc.perform(get("/promotions/combos/quote").param("products", pipe + "," + tape)
                    .with(token(tenant, role))).andReturn().getResponse().getStatus()).isEqualTo(403);
        }
    }

    @Test
    void aBusinessNeverSeesOrUsesTheProductsOrDecisionsOfAnother() throws Exception {
        approve(tenant, "owner", Uuid7.next(), 12_000, pipe, tape);

        MvcResult foreign = approve(otherTenant, "owner", Uuid7.next(), 12_000, pipe, tape);

        assertThat(JSON.readTree(foreign.getResponse().getContentAsString()).get("code").asString()).isEqualTo("unknown_product");
        assertThat(decisions(otherTenant)).isEmpty();
        assertThat(admin.queryForObject("""
                SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE relname = 'combo_decision'""",
                Boolean.class)).isTrue();
    }

    // --- helpers ----------------------------------------------------------------------------------------------

    private UUID product(UUID business, String name, long priceE4, Long costE6) {
        UUID id = Uuid7.next();
        // Through the application role, so the catalog triggers run as in production.
        TenantContext.runAs(business, () -> transaction.executeWithoutResult(status -> app.update("""
                INSERT INTO product (id, name, unit, idempotency_key, sat_product_key, sat_unit_key, unit_price_e4, unit_cost_e6)
                VALUES (?, ?, 'piece', ?, '40141700', 'H87', ?, ?)""", id, name, Uuid7.next(), priceE4, costE6)));
        return id;
    }

    private JsonNode quote(UUID business, UUID first, UUID second) throws Exception {
        MvcResult result = mvc.perform(get("/promotions/combos/quote").param("products", first + "," + second)
                .with(token(business, "owner"))).andReturn();
        assertThat(result.getResponse().getStatus()).isEqualTo(200);
        return JSON.readTree(result.getResponse().getContentAsString());
    }

    private JsonNode decisions(UUID business) throws Exception {
        MvcResult result = mvc.perform(get("/promotions/combos/decisions").with(token(business, "owner"))).andReturn();
        assertThat(result.getResponse().getStatus()).isEqualTo(200);
        return JSON.readTree(result.getResponse().getContentAsString());
    }

    private static ObjectNode suggestion() {
        return JSON.createObjectNode().put("suggestedOn", TODAY).put("lift", 3.25).put("attachRate", 0.6).put("basketsTogether", 12);
    }

    private static ObjectNode approvalBody(UUID id, long price, UUID first, UUID second) {
        ObjectNode body = JSON.createObjectNode().put("id", id.toString()).put("bundlePriceCents", price)
                .put("validFrom", TODAY).putNull("validUntil");
        body.putArray("productIds").add(first.toString()).add(second.toString());
        body.set("suggestion", suggestion());
        return body;
    }

    private MvcResult approve(UUID business, String role, UUID id, long price, UUID first, UUID second) throws Exception {
        return post(business, role, "/promotions/combos/approvals", approvalBody(id, price, first, second));
    }

    private MvcResult dismiss(UUID business, String role, UUID id, int days, UUID first, UUID second) throws Exception {
        ObjectNode body = JSON.createObjectNode().put("id", id.toString()).put("days", days);
        body.putArray("productIds").add(first.toString()).add(second.toString());
        body.set("suggestion", suggestion());
        return post(business, role, "/promotions/combos/dismissals", body);
    }

    private MvcResult post(UUID business, String role, String path, JsonNode body) throws Exception {
        return mvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post(path)
                .with(token(business, role)).contentType(MediaType.APPLICATION_JSON).content(body.toString())).andReturn();
    }

    private JwtRequestPostProcessor token(UUID business, String role) {
        String subject = role + "-" + business;
        admin.update("INSERT INTO app_user (id, tenant_id, display_name, role, idp_subject) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING",
                Uuid7.next(), business, role, role, subject);
        // aal2: the session passed the second factor, which Supabase Auth requires of an owner (ADR 0118).
        return jwt().jwt(token -> token.subject(subject).claim("tenant_id", business.toString()).claim("aal", "aal2"));
    }
}
