package io.github.mauriciotorrez1.pos.core.promotions;

import io.github.mauriciotorrez1.pos.core.promotions.PromotionEvaluator.AppliedRule;
import io.github.mauriciotorrez1.pos.core.promotions.PromotionEvaluator.Evaluation;
import io.github.mauriciotorrez1.pos.core.promotions.PromotionEvaluator.EvaluatedLine;
import io.github.mauriciotorrez1.pos.core.promotions.PromotionEvaluator.StoredRule;
import io.github.mauriciotorrez1.pos.core.reporting.AuditEntry;
import io.github.mauriciotorrez1.pos.core.reporting.AuditLog;
import io.github.mauriciotorrez1.pos.money.MoneyException;
import io.github.mauriciotorrez1.pos.money.Quantity;
import io.github.mauriciotorrez1.pos.money.Unit;
import io.github.mauriciotorrez1.pos.money.UnitPrice;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Objects;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ArrayNode;
import tools.jackson.databind.node.ObjectNode;

/**
 * Checks the promotions a register applied to a sale (F3-14, ADR 0144). It evaluates the sale again with the Java twin
 * of the register's evaluator and the rules as they stood when the sale was completed. A sale whose discount differs
 * is flagged for the owner and audited; it is never rejected nor rewritten, because the customer already paid what the
 * register charged.
 */
@Service
public class SalePromotionCheck {

    /** The reason of a sale whose lines got a different discount than the rules give. */
    static final String DISCOUNT_DIFFERS = "discount_differs";
    /** The reason of a sale the core could not evaluate, such as a line with a quantity the evaluator refuses. */
    static final String COULD_NOT_REVALIDATE = "could_not_revalidate";
    /** The action of the audit entry the owner reviews. */
    static final String AUDIT_ACTION = "promotion.sale.discrepancy";

    private static final JsonMapper JSON = JsonMapper.builder().build();
    private static final DateTimeFormatter MOMENT = DateTimeFormatter.ofPattern("uuuu-MM-dd'T'HH:mm:ss.SSSX", Locale.ROOT);
    private static final String BUSINESS_TIME_ZONE = "America/Mexico_City";

    private final JdbcTemplate jdbc;
    private final AuditLog auditLog;

    SalePromotionCheck(JdbcTemplate jdbc, AuditLog auditLog) {
        this.jdbc = jdbc;
        this.auditLog = auditLog;
    }

    /**
     * One discount the register says a rule gave a line.
     *
     * @param ruleId        the rule
     * @param ruleRevision  the revision the register had
     * @param discountCents what it took off
     */
    public record ClaimedDiscount(UUID ruleId, long ruleRevision, long discountCents) {
    }

    /**
     * A line promotions could touch, as the register uploaded it.
     *
     * @param lineId          the line
     * @param productId       its product
     * @param unitPriceE4     its price before promotions (ADR 0011)
     * @param quantityMilli   what was sold, in thousandths
     * @param unit            the unit as the contract writes it: {@code piece}, {@code meter}, {@code kilogram} or {@code liter}
     * @param baseAmountCents what the register says it cost before promotions
     * @param discounts       what each rule took off, in the order they applied; empty when none did
     */
    public record ClaimedLine(UUID lineId, UUID productId, long unitPriceE4, long quantityMilli, String unit,
            long baseAmountCents, List<ClaimedDiscount> discounts) {

        /** Checks the mandatory parts and copies the discounts. */
        public ClaimedLine {
            Objects.requireNonNull(lineId, "lineId");
            Objects.requireNonNull(productId, "productId");
            Objects.requireNonNull(unit, "unit");
            discounts = List.copyOf(discounts);
        }

        /** The sum of the discounts the register applied. */
        public long discountCents() {
            return discounts.stream().mapToLong(ClaimedDiscount::discountCents).sum();
        }
    }

    /**
     * Evaluates a sale again and flags it when its discount differs. A sale with no line promotions could touch (a
     * register older than F3-14, or only special prices) is not checked.
     *
     * @param saleId      the sale, already stored in this transaction
     * @param completedAt when the register completed it, which picks the rules and the business day
     * @param lines       the lines promotions could touch, in the order of the ticket
     * @return {@code true} when the sale was flagged
     */
    @Transactional(propagation = Propagation.MANDATORY)
    public boolean check(UUID saleId, OffsetDateTime completedAt, List<ClaimedLine> lines) {
        return check(saleId, completedAt, lines, CouponRedemptions.SaleCoupon.NONE);
    }

    /**
     * Evaluates a sale with a coupon again (F3-15, ADR 0153): the rule of a coupon of a percent or an amount joins the
     * rules in force, and the rule a coupon unlocks may apply. Everything else is as without a coupon.
     *
     * @param saleId      the sale, already stored in this transaction
     * @param completedAt when the register completed it, which picks the rules and the business day
     * @param lines       the lines promotions could touch, in the order of the ticket
     * @param coupon      what the coupon of the sale adds, from {@link CouponRedemptions#recordSale}
     * @return {@code true} when the sale was flagged
     */
    @Transactional(propagation = Propagation.MANDATORY)
    public boolean check(UUID saleId, OffsetDateTime completedAt, List<ClaimedLine> lines, CouponRedemptions.SaleCoupon coupon) {
        if (lines.isEmpty()) {
            return false;
        }
        long applied = lines.stream().mapToLong(ClaimedLine::discountCents).sum();
        Evaluation evaluation;
        try {
            List<StoredRule> rules = new ArrayList<>(rulesAt(completedAt));
            rules.addAll(coupon.rules());
            evaluation = PromotionEvaluator.evaluate(rules, promotionLines(lines), momentOf(completedAt),
                    BUSINESS_TIME_ZONE, coupon.unlockedRuleIds());
        } catch (PromotionException | MoneyException | IllegalArgumentException unusable) {
            ObjectNode detail = JSON.createObjectNode().put("error", unusable.getMessage());
            flag(saleId, COULD_NOT_REVALIDATE, applied, null, detail);
            return true;
        }
        ArrayNode differing = differingLines(lines, evaluation.lines());
        if (differing.isEmpty()) {
            return false;
        }
        ObjectNode detail = JSON.createObjectNode();
        detail.set("lines", differing);
        flag(saleId, DISCOUNT_DIFFERS, applied, evaluation.totalDiscountCents(), detail);
        return true;
    }

    /** Every rule in force when the sale was completed: the newest revision recorded by then, unless it was a removal. */
    private List<StoredRule> rulesAt(OffsetDateTime completedAt) {
        return jdbc.query("""
                SELECT rule_id, definition::text AS definition FROM (
                    SELECT DISTINCT ON (rule_id) rule_id, definition, removed FROM promotion_rule_revision
                    WHERE recorded_at <= ? ORDER BY rule_id, revision DESC) newest
                WHERE NOT removed ORDER BY rule_id
                """, (row, index) -> new StoredRule(row.getString("rule_id"), JSON.readTree(row.getString("definition"))),
                completedAt);
    }

    private static List<PromotionLine> promotionLines(List<ClaimedLine> lines) {
        List<PromotionLine> promotionLines = new ArrayList<>(lines.size());
        for (ClaimedLine line : lines) {
            Unit unit = Unit.fromCode(line.unit());
            // The catalog has no category nor brand yet, as in the register (ADR 0141).
            promotionLines.add(new PromotionLine(line.lineId().toString(), line.productId().toString(), null, null,
                    new UnitPrice(line.unitPriceE4()), new Quantity(line.quantityMilli(), unit)));
        }
        return promotionLines;
    }

    /** The moment in the form both evaluators read: UTC with milliseconds, as the register's {@code toISOString}. */
    static String momentOf(OffsetDateTime completedAt) {
        return MOMENT.format(completedAt.withOffsetSameInstant(ZoneOffset.UTC));
    }

    private static ArrayNode differingLines(List<ClaimedLine> claimed, List<EvaluatedLine> expected) {
        ArrayNode differing = JSON.createArrayNode();
        for (int index = 0; index < claimed.size(); index++) {
            ClaimedLine line = claimed.get(index);
            EvaluatedLine evaluated = expected.get(index);
            if (line.discountCents() == evaluated.discountCents() && line.baseAmountCents() == evaluated.baseAmountCents()) {
                continue;
            }
            ObjectNode entry = differing.addObject()
                    .put("lineId", line.lineId().toString())
                    .put("productId", line.productId().toString())
                    .put("appliedBaseCents", line.baseAmountCents())
                    .put("expectedBaseCents", evaluated.baseAmountCents())
                    .put("appliedDiscountCents", line.discountCents())
                    .put("expectedDiscountCents", evaluated.discountCents());
            ArrayNode appliedRules = entry.putArray("appliedRules");
            for (ClaimedDiscount discount : line.discounts()) {
                appliedRules.addObject().put("ruleId", discount.ruleId().toString())
                        .put("ruleRevision", discount.ruleRevision()).put("discountCents", discount.discountCents());
            }
            ArrayNode expectedRules = entry.putArray("expectedRules");
            for (AppliedRule rule : evaluated.applied()) {
                expectedRules.addObject().put("ruleId", rule.ruleId()).put("discountCents", rule.discountCents());
            }
        }
        return differing;
    }

    private void flag(UUID saleId, String reason, long appliedCents, Long expectedCents, ObjectNode detail) {
        jdbc.update("""
                INSERT INTO promotion_discrepancy (sale_id, reason, applied_discount_cents, expected_discount_cents, detail)
                VALUES (?, ?, ?, ?, ?::jsonb)
                """, saleId, reason, appliedCents, expectedCents, detail.toString());
        ObjectNode summary = JSON.createObjectNode().put("reason", reason).put("appliedDiscountCents", appliedCents);
        if (expectedCents == null) {
            summary.putNull("expectedDiscountCents");
        } else {
            summary.put("expectedDiscountCents", expectedCents);
        }
        auditLog.record(new AuditEntry(null, AUDIT_ACTION, "sale", saleId, null, summary.toString()));
    }
}
