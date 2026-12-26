package io.github.mauriciotorrez1.pos.core.sync;

import static io.github.mauriciotorrez1.pos.core.sync.SyncFixtures.JSON;
import static io.github.mauriciotorrez1.pos.core.sync.SyncFixtures.batch;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.jwt;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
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
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.JwtRequestPostProcessor;
import org.springframework.test.web.servlet.MockMvc;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.node.ObjectNode;

/**
 * Coupons on real PostgreSQL with row-level security (F3-15, ADR 0153): the owner creates them, a register claims one
 * before charging, and the sale that used it turns the claim into a use exactly once, however often it arrives.
 */
@SpringBootTest(classes = CoreApplication.class)
@AutoConfigureMockMvc
@Import(PostgresTestConfiguration.class)
class CouponsTest {

    /** Three brushes of $50.00, VAT included: $150.00 before any coupon. */
    private static final long BRUSH_PRICE_E4 = 500_000;

    @Autowired
    private MockMvc mvc;

    @Autowired
    @Qualifier("adminJdbc")
    private JdbcTemplate admin;

    private final UUID tenant = Uuid7.next();
    private final UUID register = Uuid7.next();
    private final UUID brush = Uuid7.next();
    private String credential;
    private JwtRequestPostProcessor owner;

    @BeforeEach
    void seed() {
        admin.update("INSERT INTO tenant (id, name) VALUES (?, 'Test business')", tenant);
        credential = DeviceFixtures.enroll(admin, tenant, register);
        owner = token(tenant, "owner");
    }

    @Test
    void theOwnerCreatesACouponOnceWithItsIdAndNoOtherCouponTakesItsCode() throws Exception {
        UUID id = Uuid7.next();
        ObjectNode definition = percentCoupon("VERANO10", "multi_use");

        assertThat(createCoupon(id, definition).getStatus()).isEqualTo(201);
        assertThat(createCoupon(id, definition).getStatus()).isEqualTo(200);
        MockHttpServletResponse taken = createCoupon(Uuid7.next(), definition);
        assertThat(taken.getStatus()).isEqualTo(409);
        assertThat(codeOf(taken)).isEqualTo("coupon_code_taken");
        MockHttpServletResponse lowercase = createCoupon(Uuid7.next(), percentCoupon("verano", "multi_use"));
        assertThat(lowercase.getStatus()).isEqualTo(422);
        assertThat(codeOf(lowercase)).isEqualTo("invalid_code");
        assertThat(admin.queryForObject("SELECT count(*) FROM audit_log WHERE tenant_id = ? AND action = 'coupon.created'",
                Integer.class, tenant)).isEqualTo(1);
        assertThat(mvc.perform(get("/coupons").with(token(tenant, "manager"))).andReturn().getResponse().getStatus())
                .isEqualTo(403);
    }

    @Test
    void theCodeOfACouponNeverChangesButItCanBePausedOverTheRevisionTheOwnerSaw() throws Exception {
        UUID id = Uuid7.next();
        createCoupon(id, percentCoupon("VERANO10", "multi_use"));

        MockHttpServletResponse renamed = update(id, 1, percentCoupon("OTONO10", "multi_use"));
        assertThat(codeOf(renamed)).isEqualTo("coupon_code_immutable");
        assertThat(update(id, 1, percentCoupon("VERANO10", "multi_use").put("active", false)).getStatus()).isEqualTo(200);
        assertThat(codeOf(update(id, 1, percentCoupon("VERANO10", "multi_use")))).isEqualTo("coupon_conflict");

        assertThat(codeOf(claim(Uuid7.next(), "verano10"))).isEqualTo("coupon_inactive");
    }

    @Test
    void aCouponThatUnlocksARuleNeedsARuleOnlyForCoupons() throws Exception {
        UUID plainRule = insertRule(false);
        UUID couponRule = insertRule(true);

        assertThat(codeOf(createCoupon(Uuid7.next(), ruleCoupon("REGALO1", plainRule)))).isEqualTo("coupon_rule_not_coupon_only");
        assertThat(createCoupon(Uuid7.next(), ruleCoupon("REGALO2", couponRule)).getStatus()).isEqualTo(201);
    }

    @Test
    void aSingleUseCouponIsSetAsideForOneRegisterAndAnsweredTheSameWhenAskedAgain() throws Exception {
        UUID couponId = Uuid7.next();
        createCoupon(couponId, percentCoupon("REGALO-7F3K", "single_use"));
        UUID first = Uuid7.next();

        MockHttpServletResponse claimed = claim(first, "  regalo-7f3k ");
        assertThat(claimed.getStatus()).isEqualTo(200);
        JsonNode body = JSON.readTree(claimed.getContentAsString());
        assertThat(body.get("offlineAllowed").asBoolean()).isFalse();
        assertThat(body.get("rules").get(0).get("id").asString()).isEqualTo(couponId.toString());
        assertThat(body.get("rules").get(0).get("definition").get("action").get("type").asString()).isEqualTo("order_percent_off");

        assertThat(claim(first, "REGALO-7F3K").getStatus()).isEqualTo(200);
        assertThat(codeOf(claim(first, "VERANO10"))).isEqualTo("claim_conflict");
        assertThat(codeOf(claim(Uuid7.next(), "REGALO-7F3K"))).isEqualTo("coupon_exhausted");

        release(first);
        release(first);
        assertThat(claim(Uuid7.next(), "REGALO-7F3K").getStatus()).isEqualTo(200);
    }

    @Test
    void aCouponWithALimitPerCustomerNeedsTheCustomerOfTheSale() throws Exception {
        createCoupon(Uuid7.next(), percentCoupon("CLIENTE5", "multi_use").put("maxPerBuyer", 1));
        UUID customer = Uuid7.next();

        assertThat(codeOf(claim(Uuid7.next(), "CLIENTE5"))).isEqualTo("coupon_customer_required");
        assertThat(claimFor(Uuid7.next(), "CLIENTE5", customer).getStatus()).isEqualTo(200);
        assertThat(codeOf(claimFor(Uuid7.next(), "CLIENTE5", customer))).isEqualTo("coupon_buyer_limit");
        assertThat(claimFor(Uuid7.next(), "CLIENTE5", Uuid7.next()).getStatus()).isEqualTo(200);
    }

    @Test
    void theSaleThatUsedAClaimRedeemsItOnceWithoutFlaggingItsDiscount() throws Exception {
        UUID couponId = Uuid7.next();
        createCoupon(couponId, percentCoupon("REGALO-7F3K", "single_use"));
        UUID redemption = Uuid7.next();
        claim(redemption, "REGALO-7F3K");
        UUID saleId = Uuid7.next();
        ObjectNode operation = brushesWithCoupon(saleId, couponId, redemption, "REGALO-7F3K", couponId, 1_500, false);

        assertThat(push(operation)).isEqualTo("accepted");
        assertThat(push(operation)).isEqualTo("duplicate");

        Map<String, Object> use = admin.queryForMap(
                "SELECT status, sale_id, out_of_policy FROM coupon_redemption WHERE tenant_id = ? AND id = ?", tenant, redemption);
        assertThat(use).containsEntry("status", "redeemed").containsEntry("sale_id", saleId);
        assertThat(use.get("out_of_policy")).isNull();
        assertThat(discrepancies(saleId)).isZero();
        JsonNode listed = JSON.readTree(mvc.perform(get("/coupons").with(owner)).andReturn().getResponse().getContentAsString());
        assertThat(listed.get(0).get("redeemed").asLong()).isEqualTo(1);
        assertThat(listed.get(0).get("held").asLong()).isZero();

        // Another sale that names the same use does not count again; the owner sees it in the audit.
        UUID other = Uuid7.next();
        assertThat(push(brushesWithCoupon(other, couponId, redemption, "REGALO-7F3K", couponId, 1_500, false))).isEqualTo("accepted");
        assertThat(admin.queryForObject("SELECT count(*) FROM coupon_redemption WHERE tenant_id = ?", Integer.class, tenant)).isEqualTo(1);
        assertThat(outOfPolicy(other)).isEqualTo("redemption_reused");
    }

    @Test
    void aCouponOfManyUsesAcceptedOfflineIsRedeemedAndASingleUseOneIsKeptButMarked() throws Exception {
        UUID multi = Uuid7.next();
        createCoupon(multi, percentCoupon("VERANO10", "multi_use"));
        UUID single = Uuid7.next();
        createCoupon(single, percentCoupon("REGALO-7F3K", "single_use"));
        UUID offlineSale = Uuid7.next();
        UUID wrongSale = Uuid7.next();

        assertThat(push(brushesWithCoupon(offlineSale, multi, Uuid7.next(), "VERANO10", multi, 1_500, true))).isEqualTo("accepted");
        assertThat(push(brushesWithCoupon(wrongSale, single, Uuid7.next(), "REGALO-7F3K", single, 1_500, true))).isEqualTo("accepted");

        assertThat(admin.queryForObject("SELECT out_of_policy FROM coupon_redemption WHERE tenant_id = ? AND sale_id = ?",
                String.class, tenant, offlineSale)).isNull();
        assertThat(outOfPolicy(wrongSale)).isEqualTo("not_offline_eligible");
        assertThat(discrepancies(offlineSale)).isZero();
    }

    @Test
    void aDiscountThatTheCouponDoesNotGiveIsFlaggedAndACouponTheCoreDoesNotKnowIsKept() throws Exception {
        UUID couponId = Uuid7.next();
        createCoupon(couponId, percentCoupon("VERANO10", "multi_use"));
        UUID tooMuch = Uuid7.next();
        UUID unknown = Uuid7.next();
        UUID unknownCoupon = Uuid7.next();

        assertThat(push(brushesWithCoupon(tooMuch, couponId, Uuid7.next(), "VERANO10", couponId, 3_000, true))).isEqualTo("accepted");
        assertThat(push(brushesWithCoupon(unknown, unknownCoupon, Uuid7.next(), "NOEXISTE", unknownCoupon, 1_500, true)))
                .isEqualTo("accepted");

        assertThat(discrepancies(tooMuch)).isEqualTo(1);
        assertThat(outOfPolicy(unknown)).isEqualTo("coupon_unknown");
        assertThat(discrepancies(unknown)).isEqualTo(1);
    }

    @Test
    void aRuleOnlyForCouponsJustifiesItsDiscountOnlyOnASaleWhoseCouponUnlocksIt() throws Exception {
        UUID rule = insertRule(true);
        UUID couponId = Uuid7.next();
        createCoupon(couponId, ruleCoupon("REGALO2", rule));
        UUID redemption = Uuid7.next();
        JsonNode claimed = JSON.readTree(claim(redemption, "REGALO2").getContentAsString());
        assertThat(claimed.get("unlockedRuleIds").get(0).asString()).isEqualTo(rule.toString());
        UUID withCoupon = Uuid7.next();
        UUID withoutCoupon = Uuid7.next();

        assertThat(push(brushesWithCoupon(withCoupon, couponId, redemption, "REGALO2", rule, 1_500, false))).isEqualTo("accepted");
        ObjectNode noCoupon = brushesWithCoupon(withoutCoupon, couponId, Uuid7.next(), "REGALO2", rule, 1_500, false);
        ((ObjectNode) noCoupon.get("payload")).remove("coupon");
        assertThat(push(noCoupon)).isEqualTo("accepted");

        assertThat(discrepancies(withCoupon)).isZero();
        assertThat(discrepancies(withoutCoupon)).isEqualTo(1);
    }

    @Test
    void aRegisterOfAnotherBusinessCannotClaimTheCoupon() throws Exception {
        createCoupon(Uuid7.next(), percentCoupon("VERANO10", "multi_use"));
        UUID otherTenant = Uuid7.next();
        UUID otherRegister = Uuid7.next();
        admin.update("INSERT INTO tenant (id, name) VALUES (?, 'Other business')", otherTenant);
        String otherCredential = DeviceFixtures.enroll(admin, otherTenant, otherRegister);

        MockHttpServletResponse refused = mvc.perform(post("/coupons/redemptions").with(DeviceFixtures.device(otherCredential))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(JSON.createObjectNode().put("redemptionId", Uuid7.next().toString()).put("code", "VERANO10").toString()))
                .andReturn().getResponse();
        assertThat(codeOf(refused)).isEqualTo("coupon_not_found");
        assertThat(mvc.perform(post("/coupons/redemptions").with(owner).contentType(MediaType.APPLICATION_JSON)
                .content("{}")).andReturn().getResponse().getStatus()).isEqualTo(403);
    }

    // --- helpers ----------------------------------------------------------------------------------------------

    private static ObjectNode percentCoupon(String code, String usage) {
        ObjectNode definition = JSON.createObjectNode()
                .put("schemaVersion", 1).put("code", code).put("name", "Cupón de prueba").put("active", true)
                .put("usage", usage).putNull("validFrom").putNull("validUntil").putNull("maxRedemptions").putNull("maxPerBuyer");
        definition.putObject("benefit").put("kind", "percent_off").put("percentBp", 1000).put("minOrderCents", 0);
        return definition;
    }

    private static ObjectNode ruleCoupon(String code, UUID rule) {
        ObjectNode definition = percentCoupon(code, "single_use");
        definition.putObject("benefit").put("kind", "rule").put("ruleId", rule.toString());
        return definition;
    }

    /** A rule of version 3: 10 % off the brushes, only with a coupon or for everyone. */
    private UUID insertRule(boolean couponOnly) {
        UUID id = Uuid7.next();
        ObjectNode definition = JSON.createObjectNode().put("schemaVersion", 3).put("name", "10 % en brochas")
                .put("active", true).put("priority", 10).put("stackable", false).putNull("validFrom").putNull("validUntil");
        ObjectNode target = definition.putObject("target").put("kind", "products");
        target.putArray("productIds").add(brush.toString());
        definition.putObject("condition").put("minQuantityMilli", 0);
        definition.putObject("action").put("type", "percent_off").put("percentBp", 1000);
        definition.put("couponOnly", couponOnly);
        admin.update("INSERT INTO promotion_rule (id, tenant_id, revision, definition) VALUES (?, ?, 1, ?::jsonb)",
                id, tenant, definition.toString());
        return id;
    }

    private MockHttpServletResponse createCoupon(UUID id, ObjectNode definition) throws Exception {
        ObjectNode body = JSON.createObjectNode().put("id", id.toString());
        body.set("definition", definition);
        return mvc.perform(post("/coupons").with(owner).contentType(MediaType.APPLICATION_JSON).content(body.toString()))
                .andReturn().getResponse();
    }

    private MockHttpServletResponse update(UUID id, long revision, ObjectNode definition) throws Exception {
        ObjectNode body = JSON.createObjectNode().put("revision", revision);
        body.set("definition", definition);
        return mvc.perform(put("/coupons/" + id).with(owner).contentType(MediaType.APPLICATION_JSON).content(body.toString()))
                .andReturn().getResponse();
    }

    private MockHttpServletResponse claim(UUID redemption, String code) throws Exception {
        return claimFor(redemption, code, null);
    }

    private MockHttpServletResponse claimFor(UUID redemption, String code, UUID customer) throws Exception {
        ObjectNode body = JSON.createObjectNode().put("redemptionId", redemption.toString()).put("code", code);
        if (customer != null) {
            body.put("customerId", customer.toString());
        }
        return mvc.perform(post("/coupons/redemptions").with(DeviceFixtures.device(credential))
                .contentType(MediaType.APPLICATION_JSON).content(body.toString())).andReturn().getResponse();
    }

    private void release(UUID redemption) throws Exception {
        mvc.perform(delete("/coupons/redemptions/" + redemption).with(DeviceFixtures.device(credential)))
                .andExpect(status().isNoContent());
    }

    private static String codeOf(MockHttpServletResponse response) throws Exception {
        return JSON.readTree(response.getContentAsString()).get("code").asString();
    }

    /** Three brushes with what the register says a coupon (or the rule it unlocked) took off the $150.00. */
    private ObjectNode brushesWithCoupon(UUID saleId, UUID couponId, UUID redemption, String code, UUID ruleId, long discount,
                                         boolean offline) {
        long total = 15_000 - discount;
        long subtotal = (total * 10_000 + 5_800) / 11_600;
        ObjectNode payload = JSON.createObjectNode();
        payload.put("saleId", saleId.toString());
        payload.put("folio", 130);
        payload.putNull("cashSessionId");
        payload.putNull("cashierId");
        payload.put("completedAt", Instant.now().plusSeconds(2).truncatedTo(ChronoUnit.MILLIS).toString());
        payload.put("subtotalCents", subtotal);
        payload.put("taxCents", total - subtotal);
        payload.put("totalCents", total);
        ObjectNode line = payload.putArray("lines").addObject();
        line.put("id", Uuid7.next().toString());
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
        promotion.putArray("discounts").addObject().put("ruleId", ruleId.toString()).put("ruleRevision", 1)
                .put("ruleName", "Cupón " + code).put("discountCents", discount);
        ObjectNode payment = payload.putArray("payments").addObject();
        payment.put("id", Uuid7.next().toString());
        payment.put("method", "cash");
        payment.put("amountCents", total);
        payment.putNull("reference");
        payload.putObject("coupon").put("redemptionId", redemption.toString()).put("couponId", couponId.toString())
                .put("code", code).put("couponRevision", 1).put("offline", offline);
        return SyncFixtures.operation(Uuid7.next(), "sale.completed", payload);
    }

    private String push(ObjectNode operation) throws Exception {
        String body = mvc.perform(post("/sync/push").with(DeviceFixtures.device(credential))
                        .contentType(MediaType.APPLICATION_JSON).content(batch(register, operation).toString()))
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString();
        return JSON.readTree(body).get("results").get(0).get("status").asString();
    }

    private int discrepancies(UUID saleId) {
        Integer count = admin.queryForObject("SELECT count(*) FROM promotion_discrepancy WHERE tenant_id = ? AND sale_id = ?",
                Integer.class, tenant, saleId);
        return count == null ? 0 : count;
    }

    private String outOfPolicy(UUID saleId) {
        List<String> reasons = admin.queryForList("""
                SELECT new_value::jsonb ->> 'reason' FROM audit_log
                WHERE tenant_id = ? AND action = 'coupon.redemption.out_of_policy' AND entity_id = ?
                """, String.class, tenant, saleId);
        return reasons.isEmpty() ? null : reasons.get(0);
    }

    private JwtRequestPostProcessor token(UUID business, String role) {
        String subject = role + "-" + business;
        admin.update("INSERT INTO app_user (id, tenant_id, display_name, role, idp_subject) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING",
                Uuid7.next(), business, role, role, subject);
        return jwt().jwt(token -> token.subject(subject).claim("tenant_id", business.toString()).claim("aal", "aal2"));
    }
}
