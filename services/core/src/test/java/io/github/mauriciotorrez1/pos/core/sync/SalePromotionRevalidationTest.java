package io.github.mauriciotorrez1.pos.core.sync;

import static io.github.mauriciotorrez1.pos.core.sync.SyncFixtures.JSON;
import static io.github.mauriciotorrez1.pos.core.sync.SyncFixtures.batch;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.jwt;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import io.github.mauriciotorrez1.pos.core.CoreApplication;
import io.github.mauriciotorrez1.pos.db.PostgresTestConfiguration;
import io.github.mauriciotorrez1.pos.id.Uuid7;
import io.github.mauriciotorrez1.pos.security.DeviceFixtures;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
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
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.node.ObjectNode;

/**
 * The core checks again the promotions of every sale it receives (F3-14, ADR 0144), on real PostgreSQL with row-level
 * security: it stores them on the lines, flags a sale whose discount differs without rejecting it, and quarantines only
 * a line whose discounts do not explain its total.
 */
@SpringBootTest(classes = CoreApplication.class)
@AutoConfigureMockMvc
@Import(PostgresTestConfiguration.class)
class SalePromotionRevalidationTest {

    /** Three brushes of $50.00, with VAT included. */
    private static final long BRUSH_PRICE_E4 = 500_000;
    private static final String RULE_NAME = "3x2 en brochas";

    @Autowired
    private MockMvc mvc;

    @Autowired
    @Qualifier("adminJdbc")
    private JdbcTemplate admin;

    private final UUID tenant = Uuid7.next();
    private final UUID register = Uuid7.next();
    private final UUID brush = Uuid7.next();
    private final UUID rule = Uuid7.next();
    private String credential;

    @BeforeEach
    void seed() {
        admin.update("INSERT INTO tenant (id, name) VALUES (?, 'Test business')", tenant);
        credential = DeviceFixtures.enroll(admin, tenant, register);
    }

    @Test
    void aSaleWithTheDiscountTheRulesGiveIsStoredWithItsPromotionsAndNotFlagged() throws Exception {
        createThreeForTwo();
        UUID saleId = Uuid7.next();
        UUID lineId = Uuid7.next();

        assertThat(push(threeBrushes(saleId, lineId, 5_000, 5_000, now()))).isEqualTo("accepted");

        assertThat(admin.queryForObject("SELECT promotion_base_cents FROM sale_line WHERE tenant_id = ? AND id = ?",
                Long.class, tenant, lineId)).isEqualTo(15_000L);
        Map<String, Object> stored = admin.queryForMap("""
                SELECT rule_id, rule_revision, rule_name, discount_cents FROM sale_line_promotion
                WHERE tenant_id = ? AND sale_line_id = ? AND position = 1
                """, tenant, lineId);
        assertThat(stored).containsEntry("rule_id", rule).containsEntry("rule_revision", 1L)
                .containsEntry("rule_name", RULE_NAME).containsEntry("discount_cents", 5_000L);
        assertThat(discrepancies(saleId)).isEmpty();
    }

    @Test
    void aSaleWithMoreDiscountThanTheRulesGiveIsAcceptedFlaggedAndAudited() throws Exception {
        createThreeForTwo();
        UUID saleId = Uuid7.next();

        // The register took $60.00 off where the 3x2 gives $50.00: the customer paid $90.00 and the sale stands.
        assertThat(push(threeBrushes(saleId, Uuid7.next(), 6_000, 6_000, now()))).isEqualTo("accepted");

        List<Map<String, Object>> flagged = discrepancies(saleId);
        assertThat(flagged).hasSize(1);
        assertThat(flagged.get(0)).containsEntry("reason", "discount_differs").containsEntry("applied_discount_cents", 6_000L)
                .containsEntry("expected_discount_cents", 5_000L);
        JsonNode line = JSON.readTree((String) flagged.get(0).get("detail")).get("lines").get(0);
        assertThat(line.get("expectedRules").get(0).get("ruleId").asString()).isEqualTo(rule.toString());
        assertThat(admin.queryForObject("""
                SELECT count(*) FROM audit_log WHERE tenant_id = ? AND action = 'promotion.sale.discrepancy' AND entity_id = ?
                """, Integer.class, tenant, saleId)).isEqualTo(1);
        assertThat(admin.queryForObject("SELECT total_cents FROM sale WHERE tenant_id = ? AND id = ?", Long.class, tenant, saleId))
                .isEqualTo(9_000L);
    }

    @Test
    void aSaleCompletedBeforeTheRuleExistedIsCheckedWithTheRulesOfItsMoment() throws Exception {
        createThreeForTwo();
        UUID saleId = Uuid7.next();

        assertThat(push(threeBrushes(saleId, Uuid7.next(), 5_000, 5_000, SyncFixtures.OCCURRED_AT))).isEqualTo("accepted");

        assertThat(discrepancies(saleId)).singleElement().satisfies(flag -> assertThat(flag)
                .containsEntry("reason", "discount_differs").containsEntry("expected_discount_cents", 0L));
    }

    @Test
    void aRemovedRuleNoLongerJustifiesADiscount() throws Exception {
        createThreeForTwo();
        admin.update("UPDATE promotion_rule SET revision = 2, deleted_at = now() WHERE tenant_id = ? AND id = ?", tenant, rule);
        UUID saleId = Uuid7.next();

        assertThat(push(threeBrushes(saleId, Uuid7.next(), 5_000, 5_000, now()))).isEqualTo("accepted");

        assertThat(discrepancies(saleId)).singleElement().satisfies(flag -> assertThat(flag)
                .containsEntry("expected_discount_cents", 0L));
    }

    @Test
    void aLineWhoseDiscountsDoNotExplainItsTotalGoesToQuarantine() throws Exception {
        createThreeForTwo();
        UUID saleId = Uuid7.next();

        // The line says $50.00 off a $150.00 base, yet it charges $90.00.
        assertThat(push(threeBrushes(saleId, Uuid7.next(), 5_000, 6_000, now()))).isEqualTo("quarantined");

        assertThat(admin.queryForObject("SELECT count(*) FROM sale WHERE tenant_id = ? AND id = ?", Integer.class, tenant, saleId))
                .isZero();
        assertThat(admin.queryForObject("SELECT count(*) FROM sale_line_promotion WHERE tenant_id = ?", Integer.class, tenant))
                .isZero();
    }

    @Test
    void aSaleOfARegisterOlderThanPromotionsIsNotChecked() throws Exception {
        createThreeForTwo();
        UUID saleId = Uuid7.next();
        ObjectNode operation = threeBrushes(saleId, Uuid7.next(), 0, 0, now());
        ((ObjectNode) operation.get("payload").get("lines").get(0)).remove("promotion");

        assertThat(push(operation)).isEqualTo("accepted");

        assertThat(discrepancies(saleId)).isEmpty();
        assertThat(admin.queryForObject("SELECT promotion_base_cents FROM sale_line WHERE tenant_id = ? AND sale_id = ?",
                Long.class, tenant, saleId)).isNull();
    }

    @Test
    void everyChangeOfARuleKeepsItsRevision() {
        createThreeForTwo();
        admin.update("UPDATE promotion_rule SET revision = 2, updated_at = now() WHERE tenant_id = ? AND id = ?", tenant, rule);

        assertThat(admin.queryForList("""
                SELECT revision FROM promotion_rule_revision WHERE tenant_id = ? AND rule_id = ? ORDER BY revision
                """, Long.class, tenant, rule)).containsExactly(1L, 2L);
    }

    @Test
    void theOwnerListsAFlaggedSaleWithItsLinesRulesAndRevisions() throws Exception {
        createThreeForTwo();
        UUID saleId = Uuid7.next();
        UUID lineId = Uuid7.next();
        push(threeBrushes(saleId, lineId, 6_000, 6_000, now()));

        JsonNode listed = getJson("/promotions/discrepancies", token(tenant, "owner"));

        assertThat(listed).hasSize(1);
        JsonNode sale = listed.get(0);
        assertThat(sale.get("saleId").asString()).isEqualTo(saleId.toString());
        assertThat(sale.get("folio").asLong()).isEqualTo(120);
        assertThat(sale.get("registerId").asString()).isEqualTo(register.toString());
        assertThat(sale.get("reason").asString()).isEqualTo("discount_differs");
        assertThat(sale.get("appliedDiscountCents").asLong()).isEqualTo(6_000);
        assertThat(sale.get("expectedDiscountCents").asLong()).isEqualTo(5_000);
        assertThat(sale.get("review").isNull()).isTrue();
        JsonNode line = sale.get("lines").get(0);
        assertThat(line.get("lineNumber").asInt()).isEqualTo(1);
        assertThat(line.get("productName").asString()).isEqualTo("Brocha de 4 pulgadas");
        assertThat(line.get("appliedRules").get(0).get("ruleName").asString()).isEqualTo(RULE_NAME);
        assertThat(line.get("appliedRules").get(0).get("ruleRevision").asLong()).isEqualTo(1);
        assertThat(line.get("expectedRules").get(0).get("ruleRevision").asLong()).isEqualTo(1);
        assertThat(line.get("expectedRules").get(0).get("ruleName").asString()).isEqualTo(RULE_NAME);
        assertThat(line.get("expectedRules").get(0).get("discountCents").asLong()).isEqualTo(5_000);
    }

    @Test
    void theListFiltersByDayAndRegister() throws Exception {
        createThreeForTwo();
        push(threeBrushes(Uuid7.next(), Uuid7.next(), 6_000, 6_000, now()));
        JwtRequestPostProcessor owner = token(tenant, "owner");

        assertThat(getJson("/promotions/discrepancies?registerId=" + Uuid7.next(), owner)).isEmpty();
        assertThat(getJson("/promotions/discrepancies?registerId=" + register, owner)).hasSize(1);
        assertThat(getJson("/promotions/discrepancies?from=2020-01-01&to=2020-01-31", owner)).isEmpty();
        assertThat(mvc.perform(get("/promotions/discrepancies?from=2026-02-01&to=2026-01-01").with(owner))
                .andReturn().getResponse().getStatus()).isEqualTo(422);
        assertThat(mvc.perform(get("/promotions/discrepancies?state=maybe").with(owner))
                .andReturn().getResponse().getStatus()).isEqualTo(422);
    }

    @Test
    void reviewingAFlaggedSaleIsAuditedOnceAndMovesItOutOfThePendingList() throws Exception {
        createThreeForTwo();
        UUID saleId = Uuid7.next();
        push(threeBrushes(saleId, Uuid7.next(), 6_000, 6_000, now()));
        JwtRequestPostProcessor owner = token(tenant, "owner");
        String id = getJson("/promotions/discrepancies", owner).get(0).get("id").asString();

        for (int attempt = 0; attempt < 2; attempt++) {
            String body = mvc.perform(post("/promotions/discrepancies/" + id + "/review").with(owner)
                            .contentType(MediaType.APPLICATION_JSON).content("{\"note\":\"Se le dio precio de mayoreo\"}"))
                    .andExpect(status().isOk()).andReturn().getResponse().getContentAsString();
            assertThat(JSON.readTree(body).get("review").get("note").asString()).isEqualTo("Se le dio precio de mayoreo");
        }

        assertThat(getJson("/promotions/discrepancies", owner)).isEmpty();
        assertThat(getJson("/promotions/discrepancies?state=reviewed", owner)).hasSize(1);
        assertThat(getJson("/promotions/discrepancies?state=all", owner)).hasSize(1);
        assertThat(admin.queryForObject("""
                SELECT count(*) FROM audit_log WHERE tenant_id = ? AND action = 'promotion.discrepancy.reviewed' AND entity_id = ?::uuid
                """, Integer.class, tenant, id)).isEqualTo(1);
    }

    @Test
    void onlyTheOwnerOfTheBusinessSeesItsFlaggedSales() throws Exception {
        createThreeForTwo();
        push(threeBrushes(Uuid7.next(), Uuid7.next(), 6_000, 6_000, now()));
        UUID otherTenant = Uuid7.next();
        admin.update("INSERT INTO tenant (id, name) VALUES (?, 'Other business')", otherTenant);
        String id = getJson("/promotions/discrepancies", token(tenant, "owner")).get(0).get("id").asString();

        assertThat(mvc.perform(get("/promotions/discrepancies").with(token(tenant, "manager")))
                .andReturn().getResponse().getStatus()).isEqualTo(403);
        assertThat(getJson("/promotions/discrepancies?state=all", token(otherTenant, "owner"))).isEmpty();
        assertThat(mvc.perform(post("/promotions/discrepancies/" + id + "/review").with(token(otherTenant, "owner")))
                .andReturn().getResponse().getStatus()).isEqualTo(404);
    }

    private JsonNode getJson(String path, JwtRequestPostProcessor caller) throws Exception {
        String body = mvc.perform(get(path).with(caller)).andExpect(status().isOk()).andReturn().getResponse().getContentAsString();
        return JSON.readTree(body);
    }

    private JwtRequestPostProcessor token(UUID business, String role) {
        String subject = role + "-" + business;
        admin.update("INSERT INTO app_user (id, tenant_id, display_name, role, idp_subject) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING",
                Uuid7.next(), business, role, role, subject);
        // aal2: the session passed the second factor, which Supabase Auth requires of an owner (ADR 0118).
        return jwt().jwt(token -> token.subject(subject).claim("tenant_id", business.toString()).claim("aal", "aal2"));
    }

    private void createThreeForTwo() {
        ObjectNode definition = JSON.createObjectNode();
        definition.put("schemaVersion", 2);
        definition.put("name", RULE_NAME);
        definition.put("active", true);
        definition.put("priority", 10);
        definition.put("stackable", false);
        definition.putNull("validFrom");
        definition.putNull("validUntil");
        ObjectNode target = definition.putObject("target");
        target.put("kind", "products");
        target.putArray("productIds").add(brush.toString());
        definition.putObject("condition").put("minQuantityMilli", 0);
        definition.putObject("action").put("type", "buy_x_pay_y").put("buyQuantity", 3).put("payQuantity", 2);
        admin.update("INSERT INTO promotion_rule (id, tenant_id, revision, definition) VALUES (?, ?, 1, ?::jsonb)",
                rule, tenant, definition.toString());
    }

    /** Slightly ahead of the database clock, so the rules just created are in force when the sale is completed. */
    private static String now() {
        return Instant.now().plusSeconds(2).truncatedTo(ChronoUnit.MILLIS).toString();
    }

    /**
     * A sale of three brushes with what the register says the 3x2 took off. {@code totalDiscount} decides what the
     * customer paid, so a line can claim one discount and charge another.
     */
    private ObjectNode threeBrushes(UUID saleId, UUID lineId, long claimedDiscount, long totalDiscount, String completedAt) {
        long total = 15_000 - totalDiscount;
        // The base without its 16 % VAT, rounded half up in integers (ADR 0023).
        long subtotal = (total * 10_000 + 5_800) / 11_600;
        ObjectNode payload = JSON.createObjectNode();
        payload.put("saleId", saleId.toString());
        payload.put("folio", 120);
        payload.putNull("cashSessionId");
        payload.putNull("cashierId");
        payload.put("completedAt", completedAt);
        payload.put("subtotalCents", subtotal);
        payload.put("taxCents", total - subtotal);
        payload.put("totalCents", total);
        ObjectNode line = payload.putArray("lines").addObject();
        line.put("id", lineId.toString());
        line.put("lineNumber", 1);
        line.put("productId", brush.toString());
        line.put("productName", "Brocha de 4 pulgadas");
        line.put("unit", "piece");
        line.put("quantityMilli", 3000);
        line.put("unitPriceE4", BRUSH_PRICE_E4);
        line.put("taxFactor", "rate");
        line.put("taxRateBp", 1600);
        line.put("subtotalCents", subtotal);
        line.put("taxCents", total - subtotal);
        line.put("lineTotalCents", total);
        ObjectNode promotion = line.putObject("promotion");
        promotion.put("baseAmountCents", 15_000);
        var discounts = promotion.putArray("discounts");
        if (claimedDiscount > 0) {
            discounts.addObject().put("ruleId", rule.toString()).put("ruleRevision", 1).put("ruleName", RULE_NAME)
                    .put("discountCents", claimedDiscount);
        }
        ObjectNode payment = payload.putArray("payments").addObject();
        payment.put("id", Uuid7.next().toString());
        payment.put("method", "cash");
        payment.put("amountCents", total);
        payment.putNull("reference");
        return SyncFixtures.operation(Uuid7.next(), "sale.completed", payload);
    }

    private String push(ObjectNode operation) throws Exception {
        String body = mvc.perform(post("/sync/push").with(DeviceFixtures.device(credential))
                        .contentType(MediaType.APPLICATION_JSON).content(batch(register, operation).toString()))
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString();
        return JSON.readTree(body).get("results").get(0).get("status").asString();
    }

    private List<Map<String, Object>> discrepancies(UUID saleId) {
        return admin.queryForList("""
                SELECT reason, applied_discount_cents, expected_discount_cents, detail::text AS detail FROM promotion_discrepancy
                WHERE tenant_id = ? AND sale_id = ?
                """, tenant, saleId);
    }
}
