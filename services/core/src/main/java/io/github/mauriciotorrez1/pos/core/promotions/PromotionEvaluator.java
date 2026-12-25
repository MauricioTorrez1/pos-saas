package io.github.mauriciotorrez1.pos.core.promotions;

import io.github.mauriciotorrez1.pos.core.promotions.PromotionRuleDefinition.AmountOff;
import io.github.mauriciotorrez1.pos.core.promotions.PromotionRuleDefinition.PercentOff;
import io.github.mauriciotorrez1.pos.core.promotions.PromotionRuleDefinition.PriceOverride;
import io.github.mauriciotorrez1.pos.money.LineAmount;
import io.github.mauriciotorrez1.pos.money.MoneyErrorCode;
import io.github.mauriciotorrez1.pos.money.MoneyException;
import io.github.mauriciotorrez1.pos.money.UnitPrice;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import tools.jackson.databind.JsonNode;

/**
 * Applies the promotions in force to a sale exactly as the register does without internet (F3-12, ADR 0141). Each
 * line gets at most one rule: the highest priority, then the largest discount, then the smallest id. A rule that would
 * give nothing does not count. The TypeScript twin is {@code promotion-evaluator.ts}, and the shared cases prove both
 * give the same cents.
 */
public final class PromotionEvaluator {

    private static final long BASIS_POINTS = 10_000L;
    private static final long HALF_BASIS_POINT_UNIT = 5_000L;
    /** The largest integer JavaScript represents exactly, the limit of every shared value. */
    private static final long MAX_SAFE_INTEGER = 9_007_199_254_740_991L;

    private PromotionEvaluator() {
    }

    /**
     * A rule as it is stored: its id and its definition, which may be one this core cannot use.
     *
     * @param id         the id of the rule, lower case
     * @param definition the parsed JSON of its definition
     */
    public record StoredRule(String id, JsonNode definition) {
    }

    /**
     * What the promotions did to one line.
     *
     * @param lineId          the id of the line
     * @param ruleId          the rule that won, or {@code null} when none applies
     * @param baseAmountCents the line before any promotion: quantity × unit price rounded half up (ADR 0011)
     * @param discountCents   the discount of the winning rule
     * @param amountCents     what the line costs now, never below zero
     */
    public record EvaluatedLine(String lineId, String ruleId, long baseAmountCents, long discountCents, long amountCents) {
    }

    /**
     * The result of an evaluation.
     *
     * @param lines              one per line, in the order of the lines
     * @param totalDiscountCents the sum of the discounts
     * @param skippedRuleIds     rules whose definition cannot be used, in the order they came
     */
    public record Evaluation(List<EvaluatedLine> lines, long totalDiscountCents, List<String> skippedRuleIds) {
    }

    private record UsableRule(String id, PromotionRuleDefinition definition) {
    }

    private record Candidate(String id, int priority, long discountCents) {

        boolean beats(Candidate best) {
            if (best == null) {
                return true;
            }
            if (priority != best.priority) {
                return priority > best.priority;
            }
            if (discountCents != best.discountCents) {
                return discountCents > best.discountCents;
            }
            return id.compareTo(best.id) < 0;
        }
    }

    /**
     * Evaluates a sale.
     *
     * @param rules    every stored rule of the business; paused, expired and unusable ones are filtered here
     * @param lines    the lines of the sale, in the order of the ticket
     * @param at       when the sale happens, ISO 8601 with its offset
     * @param timeZone the IANA time zone of the business, which picks the business day
     * @return each line with its rule and discount, the total, and the skipped rules
     * @throws PromotionException {@code invalid_moment} or {@code invalid_time_zone}
     * @throws MoneyException     {@code overflow} when the amounts exceed the range of a long
     */
    public static Evaluation evaluate(List<StoredRule> rules, List<PromotionLine> lines, String at, String timeZone) {
        LocalDate businessDate = BusinessDate.of(at, timeZone);
        List<Long> baseAmounts = lines.stream().map(line -> LineAmount.of(line.unitPrice(), line.quantity()).cents()).toList();
        Map<String, Long> quantities = quantitiesByProduct(lines);
        List<UsableRule> usable = new ArrayList<>();
        List<String> skipped = new ArrayList<>();
        for (StoredRule rule : rules) {
            try {
                usable.add(new UsableRule(rule.id(), PromotionRuleParser.parse(rule.definition())));
            } catch (PromotionException unusable) {
                skipped.add(rule.id());
            }
        }
        List<UsableRule> inForce = usable.stream().filter(rule -> rule.definition().isInForceOn(businessDate)).toList();

        List<EvaluatedLine> evaluated = new ArrayList<>(lines.size());
        long totalDiscount = 0;
        for (int index = 0; index < lines.size(); index++) {
            PromotionLine line = lines.get(index);
            long base = baseAmounts.get(index);
            Candidate best = null;
            for (UsableRule rule : inForce) {
                PromotionRuleDefinition definition = rule.definition();
                if (!definition.target().matches(line)
                        || quantities.get(line.productId()) < definition.minQuantityMilli()) {
                    continue;
                }
                Candidate candidate = new Candidate(rule.id(), definition.priority(), discountOf(definition, line, base));
                if (candidate.discountCents() > 0 && candidate.beats(best)) {
                    best = candidate;
                }
            }
            long discount = best == null ? 0 : best.discountCents();
            totalDiscount += discount;
            evaluated.add(new EvaluatedLine(line.lineId(), best == null ? null : best.id(), base, discount, base - discount));
        }
        return new Evaluation(List.copyOf(evaluated), totalDiscount, List.copyOf(skipped));
    }

    /** The discount of one rule on one line, rounded once and half up. */
    private static long discountOf(PromotionRuleDefinition definition, PromotionLine line, long baseCents) {
        long unitPriceE4 = line.unitPrice().e4();
        return switch (definition.action()) {
            case PercentOff(int percentBp) -> percentOf(baseCents, percentBp);
            // An amount off at least the price leaves the line free; below it the product never passes the line.
            case AmountOff(long amountPerUnitE4) -> amountPerUnitE4 >= unitPriceE4
                    ? baseCents
                    : Math.min(baseCents, LineAmount.of(new UnitPrice(amountPerUnitE4), line.quantity()).cents());
            case PriceOverride(long newPriceE4) -> newPriceE4 >= unitPriceE4
                    ? 0
                    : baseCents - LineAmount.of(new UnitPrice(newPriceE4), line.quantity()).cents();
        };
    }

    private static long percentOf(long baseCents, int percentBp) {
        try {
            return Math.addExact(Math.multiplyExact(baseCents, percentBp), HALF_BASIS_POINT_UNIT) / BASIS_POINTS;
        } catch (ArithmeticException tooLarge) {
            throw new MoneyException(MoneyErrorCode.OVERFLOW, baseCents + " cents exceeds the supported range", tooLarge);
        }
    }

    private static Map<String, Long> quantitiesByProduct(List<PromotionLine> lines) {
        Map<String, Long> totals = new HashMap<>();
        for (PromotionLine line : lines) {
            // Each quantity is at most a safe integer, so the sum of two fits in a long; above the safe range
            // JavaScript would lose digits, so both languages fail there.
            long total = totals.merge(line.productId(), line.quantity().milli(), Long::sum);
            if (total > MAX_SAFE_INTEGER) {
                throw new MoneyException(MoneyErrorCode.OVERFLOW,
                        "the quantity of " + line.productId() + " exceeds the supported range");
            }
        }
        return totals;
    }
}
