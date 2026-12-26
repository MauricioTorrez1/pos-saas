package io.github.mauriciotorrez1.pos.core.promotions;

import io.github.mauriciotorrez1.pos.core.promotions.PromotionRuleDefinition.Action;
import io.github.mauriciotorrez1.pos.core.promotions.PromotionRuleDefinition.AmountOff;
import io.github.mauriciotorrez1.pos.core.promotions.PromotionRuleDefinition.BundleItem;
import io.github.mauriciotorrez1.pos.core.promotions.PromotionRuleDefinition.BundlePrice;
import io.github.mauriciotorrez1.pos.core.promotions.PromotionRuleDefinition.BuyXPayY;
import io.github.mauriciotorrez1.pos.core.promotions.PromotionRuleDefinition.OrderAmountOff;
import io.github.mauriciotorrez1.pos.core.promotions.PromotionRuleDefinition.OrderPercentOff;
import io.github.mauriciotorrez1.pos.core.promotions.PromotionRuleDefinition.PercentOff;
import io.github.mauriciotorrez1.pos.core.promotions.PromotionRuleDefinition.PriceOverride;
import io.github.mauriciotorrez1.pos.core.promotions.PromotionRuleDefinition.VolumePrice;
import io.github.mauriciotorrez1.pos.core.promotions.PromotionRuleDefinition.VolumeTier;
import io.github.mauriciotorrez1.pos.money.LineAmount;
import io.github.mauriciotorrez1.pos.money.MoneyErrorCode;
import io.github.mauriciotorrez1.pos.money.MoneyException;
import io.github.mauriciotorrez1.pos.money.UnitPrice;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;
import java.util.function.ToLongFunction;
import tools.jackson.databind.JsonNode;

/**
 * Applies the promotions in force to a sale exactly as the register does without internet (F3-12, F3-13, ADR 0141,
 * ADR 0144). First the rules that do not stack: each line gets at most one of them, the highest priority first; at one
 * priority a rule of a group (3x2, combo, a discount on the sale) goes before the rules of single lines, and among those
 * the larger discount and then the smaller id win. Then the rules that stack, each over what the lines still cost. A
 * discount of a group is spread over its lines in whole cents with {@link DiscountDistribution}. The TypeScript twin is
 * {@code promotion-evaluator.ts}, and the shared cases prove both give the same cents.
 */
public final class PromotionEvaluator {

    private static final long BASIS_POINTS = 10_000L;
    private static final long HALF_BASIS_POINT_UNIT = 5_000L;
    private static final long MILLI_PER_UNIT = 1_000L;
    private static final long SCALE_PER_CENT = 100_000L;
    private static final long HALF_CENT = 50_000L;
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
     * One rule that took something off a line.
     *
     * @param ruleId        the rule
     * @param discountCents what it took off, always positive
     */
    public record AppliedRule(String ruleId, long discountCents) {
    }

    /**
     * What the promotions did to one line.
     *
     * @param lineId          the id of the line
     * @param ruleId          the first rule that applied, or {@code null} when none did
     * @param applied         every rule that took something off, in the order they applied
     * @param baseAmountCents the line before any promotion: quantity × unit price rounded half up (ADR 0011)
     * @param discountCents   the sum of {@code applied}
     * @param amountCents     what the line costs now, never below zero
     */
    public record EvaluatedLine(String lineId, String ruleId, List<AppliedRule> applied, long baseAmountCents,
            long discountCents, long amountCents) {

        /** Copies the list so it cannot change afterwards. */
        public EvaluatedLine {
            applied = List.copyOf(applied);
        }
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

    private record Candidate(String id, long discountCents) {

        boolean beats(Candidate best) {
            if (best == null) {
                return true;
            }
            if (discountCents != best.discountCents) {
                return discountCents > best.discountCents;
            }
            return id.compareTo(best.id) < 0;
        }
    }

    /** A line while the rules are applied to it. */
    private static final class WorkLine {

        private final PromotionLine line;
        private final int index;
        private final long baseCents;
        private boolean taken;
        private long discountCents;
        private final List<AppliedRule> applied = new ArrayList<>();

        private WorkLine(PromotionLine line, int index, long baseCents) {
            this.line = line;
            this.index = index;
            this.baseCents = baseCents;
        }

        private long remainingCents() {
            return baseCents - discountCents;
        }

        private void apply(String ruleId, long cents) {
            if (cents > 0) {
                applied.add(new AppliedRule(ruleId, cents));
                discountCents += cents;
            }
        }
    }

    /** What a rule of a group does to one of the lines it takes part in; the discount may be zero. */
    private record GroupShare(WorkLine work, long discountCents) {
    }

    /**
     * Evaluates a sale.
     *
     * @param rules    every stored rule of the business; paused, expired and unusable ones are filtered here
     * @param lines    the lines of the sale that promotions may touch, in the order of the ticket
     * @param at       when the sale happens, ISO 8601 with its offset
     * @param timeZone the IANA time zone of the business, which picks the business day
     * @return each line with its rules and discount, the total, and the skipped rules
     * @throws PromotionException {@code invalid_moment} or {@code invalid_time_zone}
     * @throws MoneyException     {@code overflow} when the amounts exceed the range both languages share
     */
    public static Evaluation evaluate(List<StoredRule> rules, List<PromotionLine> lines, String at, String timeZone) {
        return evaluate(rules, lines, at, timeZone, Set.of());
    }

    /**
     * Evaluates a sale whose coupon unlocks some rules (F3-15, ADR 0150). A rule marked {@code couponOnly} applies only
     * when it is among them; everything else is as {@link #evaluate(List, List, String, String)}.
     *
     * @param rules           every stored rule of the business, the rule of the coupon included when it has one
     * @param lines           the lines of the sale that promotions may touch, in the order of the ticket
     * @param at              when the sale happens, ISO 8601 with its offset
     * @param timeZone        the IANA time zone of the business, which picks the business day
     * @param unlockedRuleIds the rules the coupon of the sale unlocks; empty for a sale without one
     * @return each line with its rules and discount, the total, and the skipped rules
     * @throws PromotionException {@code invalid_moment} or {@code invalid_time_zone}
     * @throws MoneyException     {@code overflow} when the amounts exceed the range both languages share
     */
    public static Evaluation evaluate(List<StoredRule> rules, List<PromotionLine> lines, String at, String timeZone,
                                      Set<String> unlockedRuleIds) {
        LocalDate businessDate = BusinessDate.of(at, timeZone);
        List<WorkLine> work = new ArrayList<>(lines.size());
        for (int index = 0; index < lines.size(); index++) {
            PromotionLine line = lines.get(index);
            work.add(new WorkLine(line, index, LineAmount.of(line.unitPrice(), line.quantity()).cents()));
        }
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
        List<UsableRule> inForce = usable.stream()
                .filter(rule -> rule.definition().isInForceOn(businessDate))
                .filter(rule -> !rule.definition().couponOnly() || unlockedRuleIds.contains(rule.id()))
                .toList();

        applyExclusive(inForce.stream().filter(rule -> !rule.definition().stackable()).toList(), work, quantities);
        applyStacked(inForce.stream().filter(rule -> rule.definition().stackable()).toList(), work, quantities);

        List<EvaluatedLine> evaluated = new ArrayList<>(work.size());
        long totalDiscount = 0;
        for (WorkLine current : work) {
            totalDiscount += current.discountCents;
            evaluated.add(new EvaluatedLine(current.line.lineId(),
                    current.applied.isEmpty() ? null : current.applied.getFirst().ruleId(), current.applied,
                    current.baseCents, current.discountCents, current.remainingCents()));
        }
        return new Evaluation(List.copyOf(evaluated), totalDiscount, List.copyOf(skipped));
    }

    /**
     * The rules that do not stack, one priority at a time from the highest. At each priority the rules of a group go
     * first, by id, over the lines no rule has yet; then each line still free takes the best rule of its own at that
     * priority. A rule that gives nothing takes no line.
     */
    private static void applyExclusive(List<UsableRule> rules, List<WorkLine> work, Map<String, Long> quantities) {
        TreeSet<Integer> priorities = new TreeSet<>(Comparator.reverseOrder());
        rules.forEach(rule -> priorities.add(rule.definition().priority()));
        for (int priority : priorities) {
            List<UsableRule> atPriority = rules.stream().filter(rule -> rule.definition().priority() == priority).toList();
            List<UsableRule> groups = atPriority.stream().filter(rule -> rule.definition().isGroup())
                    .sorted(Comparator.comparing(UsableRule::id)).toList();
            for (UsableRule rule : groups) {
                List<WorkLine> free = work.stream()
                        .filter(candidate -> !candidate.taken && rule.definition().target().matches(candidate.line)).toList();
                List<GroupShare> shares = groupShares(rule.definition(), free, candidate -> candidate.baseCents);
                if (shares.stream().anyMatch(share -> share.discountCents() > 0)) {
                    for (GroupShare share : shares) {
                        share.work().taken = true;
                        share.work().apply(rule.id(), share.discountCents());
                    }
                }
            }
            List<UsableRule> lineRules = atPriority.stream().filter(rule -> !rule.definition().isGroup()).toList();
            for (WorkLine candidateLine : work) {
                if (candidateLine.taken) {
                    continue;
                }
                long productQuantity = quantities.get(candidateLine.line.productId());
                Candidate best = null;
                for (UsableRule rule : lineRules) {
                    PromotionRuleDefinition definition = rule.definition();
                    if (!definition.target().matches(candidateLine.line) || productQuantity < definition.minQuantityMilli()) {
                        continue;
                    }
                    Candidate candidate = new Candidate(rule.id(),
                            exclusiveDiscountOf(definition.action(), candidateLine, productQuantity));
                    if (candidate.discountCents() > 0 && candidate.beats(best)) {
                        best = candidate;
                    }
                }
                if (best != null) {
                    candidateLine.taken = true;
                    candidateLine.apply(best.id(), best.discountCents());
                }
            }
        }
    }

    /** The rules that stack, from the highest priority and then by id, each over what every line still costs. */
    private static void applyStacked(List<UsableRule> rules, List<WorkLine> work, Map<String, Long> quantities) {
        List<UsableRule> ordered = rules.stream()
                .sorted(Comparator.comparing((UsableRule rule) -> -rule.definition().priority()).thenComparing(UsableRule::id))
                .toList();
        for (UsableRule rule : ordered) {
            PromotionRuleDefinition definition = rule.definition();
            List<WorkLine> targeted = work.stream().filter(candidate -> definition.target().matches(candidate.line)).toList();
            if (definition.isGroup()) {
                for (GroupShare share : groupShares(definition, targeted, WorkLine::remainingCents)) {
                    share.work().apply(rule.id(), share.discountCents());
                }
                continue;
            }
            for (WorkLine candidate : targeted) {
                if (quantities.get(candidate.line.productId()) >= definition.minQuantityMilli()) {
                    candidate.apply(rule.id(), stackedDiscountOf(definition.action(), candidate));
                }
            }
        }
    }

    /** The discount of a rule that does not stack on one line, rounded once and half up (ADR 0141). */
    private static long exclusiveDiscountOf(Action action, WorkLine work, long productQuantityMilli) {
        long unitPriceE4 = work.line.unitPrice().e4();
        long base = work.baseCents;
        return switch (action) {
            case PercentOff(int percentBp) -> percentOf(base, percentBp);
            // An amount off at least the price leaves the line free; below it the product never passes the line.
            case AmountOff(long amountPerUnitE4) -> amountPerUnitE4 >= unitPriceE4
                    ? base
                    : Math.min(base, LineAmount.of(new UnitPrice(amountPerUnitE4), work.line.quantity()).cents());
            case PriceOverride(long newPriceE4) -> newPriceE4 >= unitPriceE4
                    ? 0
                    : base - LineAmount.of(new UnitPrice(newPriceE4), work.line.quantity()).cents();
            case VolumePrice volume -> {
                Long tierPriceE4 = null;
                for (VolumeTier tier : volume.tiers()) {
                    if (productQuantityMilli >= tier.minQuantityMilli()) {
                        tierPriceE4 = tier.unitPriceE4();
                    }
                }
                yield tierPriceE4 == null || tierPriceE4 >= unitPriceE4
                        ? 0
                        : base - LineAmount.of(new UnitPrice(tierPriceE4), work.line.quantity()).cents();
            }
            default -> 0;
        };
    }

    /** The discount of a rule that stacks on one line, over what the line still costs. */
    private static long stackedDiscountOf(Action action, WorkLine work) {
        long remaining = work.remainingCents();
        return switch (action) {
            case PercentOff(int percentBp) -> percentOf(remaining, percentBp);
            case AmountOff(long amountPerUnitE4) -> amountPerUnitE4 >= work.line.unitPrice().e4()
                    ? remaining
                    : Math.min(remaining, LineAmount.of(new UnitPrice(amountPerUnitE4), work.line.quantity()).cents());
            default -> 0;
        };
    }

    private static List<GroupShare> groupShares(PromotionRuleDefinition definition, List<WorkLine> lines,
            ToLongFunction<WorkLine> weightOf) {
        return switch (definition.action()) {
            case BuyXPayY buyXPayY -> buyXPayYShares(buyXPayY, lines);
            case BundlePrice bundle -> bundleShares(bundle, lines);
            case OrderPercentOff(int percentBp, long minOrderCents) -> orderShares(lines, weightOf, minOrderCents,
                    sum -> percentOf(sum, percentBp));
            case OrderAmountOff(long amountCents, long minOrderCents) -> orderShares(lines, weightOf, minOrderCents,
                    sum -> Math.min(amountCents, sum));
            default -> List.of();
        };
    }

    /**
     * Buy X, pay Y (3x2): the whole units of the lines are lined up from the dearest to the cheapest (the first line
     * first on a tie) and taken in groups of X; the last X − Y units of each group are free. Units left out of a whole
     * group pay. A line with units in a group takes part, even when none of its units is free.
     */
    private static List<GroupShare> buyXPayYShares(BuyXPayY action, List<WorkLine> lines) {
        long buy = action.buyQuantity();
        long pay = action.payQuantity();
        List<WorkLine> ordered = lines.stream()
                .filter(work -> work.line.quantity().milli() >= MILLI_PER_UNIT)
                .sorted(Comparator.comparingLong((WorkLine work) -> -work.line.unitPrice().e4())
                        .thenComparingInt(work -> work.index))
                .toList();
        long units = 0;
        for (WorkLine work : ordered) {
            units += work.line.quantity().milli() / MILLI_PER_UNIT;
            if (units > MAX_SAFE_INTEGER) {
                throw new MoneyException(MoneyErrorCode.OVERFLOW, "the units of a buy-X-pay-Y exceed the supported range");
            }
        }
        long grouped = units / buy * buy;
        List<GroupShare> shares = new ArrayList<>();
        long position = 0;
        for (WorkLine work : ordered) {
            long start = position;
            position += work.line.quantity().milli() / MILLI_PER_UNIT;
            if (start >= grouped) {
                break;
            }
            long free = freeBefore(Math.min(position, grouped), buy, pay) - freeBefore(start, buy, pay);
            long paid = amountOf(work.line.unitPrice().e4(), work.line.quantity().milli() - free * MILLI_PER_UNIT);
            shares.add(new GroupShare(work, work.baseCents - paid));
        }
        return shares;
    }

    /** How many of the positions before this one are free: the last {@code buy − pay} of each group. */
    private static long freeBefore(long position, long buy, long pay) {
        return position / buy * (buy - pay) + Math.max(0, position % buy - pay);
    }

    /**
     * A combo at one price: as many whole combos as the lines allow, each item taken from its lines in the order of the
     * ticket. The discount is what those quantities cost minus the combos at their price, spread over the lines in
     * proportion to what each one put in.
     */
    private static List<GroupShare> bundleShares(BundlePrice action, List<WorkLine> lines) {
        long bundles = Long.MAX_VALUE;
        for (BundleItem item : action.items()) {
            long available = lines.stream().filter(work -> work.line.productId().equals(item.productId()))
                    .mapToLong(work -> work.line.quantity().milli()).sum();
            bundles = Math.min(bundles, available / item.quantityMilli());
        }
        if (bundles == 0) {
            return List.of();
        }
        record Part(WorkLine work, long amountCents) {
        }
        List<Part> consumed = new ArrayList<>();
        for (BundleItem item : action.items()) {
            long needed = bundles * item.quantityMilli();
            for (WorkLine work : lines) {
                if (needed == 0) {
                    break;
                }
                if (!work.line.productId().equals(item.productId())) {
                    continue;
                }
                long taken = Math.min(needed, work.line.quantity().milli());
                needed -= taken;
                consumed.add(new Part(work, taken == work.line.quantity().milli()
                        ? work.baseCents : amountOf(work.line.unitPrice().e4(), taken)));
            }
        }
        consumed.sort(Comparator.comparingInt(part -> part.work().index));
        long regular = consumed.stream().mapToLong(Part::amountCents).sum();
        long combosPrice;
        try {
            combosPrice = Math.multiplyExact(bundles, action.bundlePriceCents());
        } catch (ArithmeticException tooLarge) {
            combosPrice = Long.MAX_VALUE;
        }
        if (combosPrice > MAX_SAFE_INTEGER) {
            throw new MoneyException(MoneyErrorCode.OVERFLOW, "the price of the combos exceeds the supported range");
        }
        long discount = regular - combosPrice;
        if (discount <= 0) {
            return List.of();
        }
        List<Long> shares = DiscountDistribution.distribute(discount, consumed.stream().map(Part::amountCents).toList());
        List<GroupShare> result = new ArrayList<>(consumed.size());
        for (int index = 0; index < consumed.size(); index++) {
            result.add(new GroupShare(consumed.get(index).work(), shares.get(index)));
        }
        return result;
    }

    /**
     * A discount on the sale, or on the lines of a target, once they reach the minimum, spread over them in proportion
     * to what each one costs.
     */
    private static List<GroupShare> orderShares(List<WorkLine> lines, ToLongFunction<WorkLine> weightOf,
            long minOrderCents, java.util.function.LongUnaryOperator discountOf) {
        List<WorkLine> eligible = lines.stream().filter(work -> weightOf.applyAsLong(work) > 0).toList();
        List<Long> weights = eligible.stream().map(weightOf::applyAsLong).toList();
        long sum = 0;
        for (long weight : weights) {
            sum += weight;
            if (sum > MAX_SAFE_INTEGER) {
                throw new MoneyException(MoneyErrorCode.OVERFLOW, "the amount of the sale exceeds the supported range");
            }
        }
        if (sum == 0 || sum < minOrderCents) {
            return List.of();
        }
        long discount = discountOf.applyAsLong(sum);
        if (discount == 0) {
            return List.of();
        }
        List<Long> shares = DiscountDistribution.distribute(discount, weights);
        List<GroupShare> result = new ArrayList<>(eligible.size());
        for (int index = 0; index < eligible.size(); index++) {
            result.add(new GroupShare(eligible.get(index), shares.get(index)));
        }
        return result;
    }

    /** The amount of a quantity at a price, rounded half up (ADR 0011), for a part of a line that need not be whole pieces. */
    private static long amountOf(long unitPriceE4, long milli) {
        try {
            return Math.addExact(Math.multiplyExact(unitPriceE4, milli), HALF_CENT) / SCALE_PER_CENT;
        } catch (ArithmeticException tooLarge) {
            throw new MoneyException(MoneyErrorCode.OVERFLOW, unitPriceE4 + " times " + milli + " exceeds the supported range", tooLarge);
        }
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
