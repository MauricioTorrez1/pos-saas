package io.github.mauriciotorrez1.pos.core.promotions;

import io.github.mauriciotorrez1.pos.core.catalog.PricingSettings;
import io.github.mauriciotorrez1.pos.core.reporting.AuditEntry;
import io.github.mauriciotorrez1.pos.core.reporting.AuditLog;
import io.github.mauriciotorrez1.pos.money.Quantity;
import io.github.mauriciotorrez1.pos.money.TaxFactor;
import io.github.mauriciotorrez1.pos.money.TaxRate;
import io.github.mauriciotorrez1.pos.money.Unit;
import io.github.mauriciotorrez1.pos.money.UnitPrice;
import java.math.BigDecimal;
import java.text.Collator;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.OptionalLong;
import java.util.UUID;
import java.util.function.Function;
import java.util.stream.Collectors;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.RowMapper;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ObjectNode;

/**
 * The owner's decisions about the combos the analytics service suggests (F5-08, ADR 0149). Approving one checks its
 * price against the minimum margin with today's costs and creates a {@code bundle_price} promotion rule with the same
 * id; dismissing one hides it for some days. Each decision keeps the suggestion it answered, so F5-09 can compare what
 * was expected with what happened (ADR 0143).
 */
@Service
public class ComboDecisions {

    /** The day of the business, which dates a suggestion and a dismissal. */
    static final ZoneId BUSINESS_TIME_ZONE = ZoneId.of("America/Mexico_City");
    /** One unit of each product, as the analytics service prices a combo (ADR 0134). */
    static final long COMBO_QUANTITY_MILLI = 1_000;
    /** Above the 10 of a hand-made rule, so an approved combo wins a tie against an older discount. */
    static final int COMBO_PRIORITY = 100;
    static final int MAX_DISMISS_DAYS = 365;

    private static final JsonMapper JSON = JsonMapper.builder().build();
    private static final BigDecimal MAX_LIFT = new BigDecimal("99999999.9999");

    private final JdbcTemplate jdbc;
    private final TransactionTemplate transaction;
    private final PromotionRules rules;
    private final PricingSettings pricing;
    private final AuditLog auditLog;

    ComboDecisions(JdbcTemplate jdbc, TransactionTemplate transaction, PromotionRules rules, PricingSettings pricing,
            AuditLog auditLog) {
        this.jdbc = jdbc;
        this.transaction = transaction;
        this.rules = rules;
        this.pricing = pricing;
        this.auditLog = auditLog;
    }

    /**
     * What the analytics service expected of a pair when it suggested it.
     *
     * @param suggestedOn     the day the combos were asked for, the {@code suggested_on} of F5-09
     * @param lift            how many times more than chance the pair was bought together
     * @param attachRate      the larger of the two confidences, between 0 and 1
     * @param basketsTogether the tickets that had both
     */
    public record Suggestion(LocalDate suggestedOn, BigDecimal lift, BigDecimal attachRate, Integer basketsTogether) {
    }

    /**
     * An approval as the owner sends it.
     *
     * @param id               a UUIDv7 chosen by the client: the id of the decision and of its rule, and the idempotency key
     * @param productIds       the two products of the pair
     * @param bundlePriceCents the price of the combo, VAT included
     * @param validFrom        the first day, or {@code null}
     * @param validUntil       the last day, or {@code null}
     * @param suggestion       what the analysis expected
     */
    public record Approval(UUID id, List<UUID> productIds, Long bundlePriceCents, LocalDate validFrom, LocalDate validUntil,
            Suggestion suggestion) {
    }

    /**
     * A dismissal as the owner sends it.
     *
     * @param id         a UUIDv7 chosen by the client, the idempotency key
     * @param productIds the two products of the pair
     * @param days       how many days the pair stays hidden, 1 to {@value #MAX_DISMISS_DAYS}
     * @param suggestion what the analysis expected
     */
    public record Dismissal(UUID id, List<UUID> productIds, Integer days, Suggestion suggestion) {
    }

    /**
     * One product of a quote.
     *
     * @param productId      the product
     * @param name           its name in the catalog
     * @param unitPriceCents what one combo's quantity of it costs today, VAT included
     * @param costKnown      whether it has a cost
     */
    public record QuoteItem(UUID productId, String name, long unitPriceCents, boolean costKnown) {
    }

    /**
     * The prices the owner can choose from, worked out by the core with today's catalog.
     *
     * @param items               the two products
     * @param regularPriceCents   both bought apart, VAT included
     * @param costCents           the cost before VAT, or {@code null} when a cost is unknown
     * @param minMarginBp         the owner's minimum margin now
     * @param lowestPriceCents    the lowest price that keeps it, or {@code null}
     * @param suggestedPriceCents a price to start from, or {@code null}
     * @param status              {@code ok}, {@code unknown_cost} or {@code below_minimum} (no discount keeps the margin)
     */
    public record Quote(List<QuoteItem> items, long regularPriceCents, Long costCents, int minMarginBp, Long lowestPriceCents,
            Long suggestedPriceCents, String status) {
    }

    /**
     * A stored decision.
     *
     * @param id              its id, also the id of the rule of an approval
     * @param productIds      the pair, in the order the analytics service uses
     * @param decision        {@code approved} or {@code dismissed}
     * @param ruleId          the rule an approval created, or {@code null}
     * @param ruleRemoved     whether that rule was removed since
     * @param suggestion      what the analysis expected
     * @param bundlePriceCents the approved price, or {@code null}
     * @param marginBp        the margin it had when approved, or {@code null}
     * @param validFrom       the first day of the rule, or {@code null}
     * @param validUntil      the last day of the rule, or {@code null}
     * @param dismissedUntil  the last day a dismissed pair stays hidden, or {@code null}
     * @param decidedAt       when, ISO 8601
     */
    public record Decision(UUID id, List<UUID> productIds, String decision, UUID ruleId, boolean ruleRemoved,
            Suggestion suggestion, Long bundlePriceCents, Integer marginBp, LocalDate validFrom, LocalDate validUntil,
            LocalDate dismissedUntil, String decidedAt) {
    }

    /**
     * What a decision did.
     *
     * @param decision the stored decision
     * @param created  {@code false} when the same request had already made it
     */
    public record Outcome(Decision decision, boolean created) {
    }

    private record Product(UUID id, String name, UnitPrice price, Unit unit, TaxRate taxRate, Long unitCostE6) {
    }

    /**
     * Works out the prices of a pair with today's catalog and the owner's minimum margin.
     *
     * @param productIds the two products
     * @return the quote
     * @throws ComboDecisionException {@code invalid_pair} or {@code unknown_product}
     */
    public Quote quote(List<UUID> productIds) {
        List<UUID> pair = pairOf(productIds);
        return transaction.execute(status -> {
            List<Product> products = products(pair);
            int minimum = pricing.minMarginBasisPoints();
            ComboMargin margin = marginOf(products);
            List<QuoteItem> items = new ArrayList<>();
            for (Product product : products) {
                long cents = new ComboMargin(List.of(partOf(product))).regularCents();
                items.add(new QuoteItem(product.id(), product.name(), cents, product.unitCostE6() != null));
            }
            OptionalLong lowest = margin.lowestPriceCents(minimum);
            String state = margin.costCents().isEmpty() ? "unknown_cost" : lowest.isEmpty() ? "below_minimum" : "ok";
            return new Quote(items, margin.regularCents(), boxed(margin.costCents()), minimum, boxed(lowest),
                    boxed(margin.suggestedPriceCents(minimum)), state);
        });
    }

    /**
     * Approves a combo: checks its price against the minimum margin with today's costs and creates its
     * {@code bundle_price} rule, which the registers download. Sending the same request again returns what it made.
     *
     * @param approval the owner's choice
     * @param actorId  the owner
     * @return the decision, and whether this request made it
     * @throws ComboDecisionException with a code the panel shows
     * @throws PromotionException     when the rule would not pass the shared checks (for example {@code invalid_validity})
     */
    public Outcome approve(Approval approval, UUID actorId) {
        requireVersion7(approval.id());
        List<UUID> pair = pairOf(approval.productIds());
        Suggestion suggestion = checked(approval.suggestion());
        if (approval.bundlePriceCents() == null || approval.bundlePriceCents() < 0) {
            throw new ComboDecisionException("invalid_price", "The combo price is a whole number of cents, VAT included");
        }
        long price = approval.bundlePriceCents();
        return transaction.execute(status -> {
            Optional<Decision> existing = find(approval.id());
            if (existing.isPresent()) {
                return repeated(existing.get(), sameApproval(existing.get(), pair, approval, suggestion));
            }
            if (activeApproval(pair).isPresent()) {
                throw new ComboDecisionException("combo_already_approved",
                        "This pair is already a promotion; remove that rule before approving it again");
            }
            List<Product> products = products(pair);
            ComboMargin margin = marginOf(products);
            int minimum = pricing.minMarginBasisPoints();
            requireMargin(margin, price, minimum);
            ObjectNode definition = definitionOf(products, price, approval.validFrom(), approval.validUntil());
            rules.create(approval.id(), definition, actorId);
            Integer marginBp = (int) margin.marginBasisPoints(price).orElseThrow();
            jdbc.update("""
                    INSERT INTO combo_decision (id, product_a, product_b, decision, promotion_rule_id, suggested_on,
                        expected_lift, expected_attach_rate, expected_baskets_together, bundle_price_cents, min_margin_bp,
                        margin_bp, valid_from, valid_until, decided_by)
                    VALUES (?, ?, ?, 'approved', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                    approval.id(), pair.get(0), pair.get(1), approval.id(), suggestion.suggestedOn(), suggestion.lift(),
                    suggestion.attachRate(), suggestion.basketsTogether(), price, minimum, marginBp,
                    approval.validFrom(), approval.validUntil(), actorId);
            Decision saved = find(approval.id()).orElseThrow();
            audit(actorId, "promotion.combo.approved", saved, minimum);
            return new Outcome(saved, true);
        });
    }

    /**
     * Dismisses a combo: the panel stops showing the pair until the last day of the period. Sending the same request
     * again returns the same decision.
     *
     * @param dismissal the owner's choice
     * @param actorId   the owner
     * @return the decision, and whether this request made it
     * @throws ComboDecisionException with a code the panel shows
     */
    public Outcome dismiss(Dismissal dismissal, UUID actorId) {
        requireVersion7(dismissal.id());
        List<UUID> pair = pairOf(dismissal.productIds());
        Suggestion suggestion = checked(dismissal.suggestion());
        Integer days = dismissal.days();
        if (days == null || days < 1 || days > MAX_DISMISS_DAYS) {
            throw new ComboDecisionException("invalid_days", "A combo is hidden for 1 to " + MAX_DISMISS_DAYS + " days");
        }
        return transaction.execute(status -> {
            Optional<Decision> existing = find(dismissal.id());
            if (existing.isPresent()) {
                Decision found = existing.get();
                boolean same = found.decision().equals("dismissed") && found.productIds().equals(pair)
                        && found.suggestion().suggestedOn().equals(suggestion.suggestedOn())
                        && days.equals(dismissDays(found.id()));
                return repeated(found, same);
            }
            products(pair);
            LocalDate until = LocalDate.now(BUSINESS_TIME_ZONE).plusDays(days - 1L);
            jdbc.update("""
                    INSERT INTO combo_decision (id, product_a, product_b, decision, suggested_on, expected_lift,
                        expected_attach_rate, expected_baskets_together, dismiss_days, dismissed_until, decided_by)
                    VALUES (?, ?, ?, 'dismissed', ?, ?, ?, ?, ?, ?, ?)""",
                    dismissal.id(), pair.get(0), pair.get(1), suggestion.suggestedOn(), suggestion.lift(),
                    suggestion.attachRate(), suggestion.basketsTogether(), days, until, actorId);
            Decision saved = find(dismissal.id()).orElseThrow();
            audit(actorId, "promotion.combo.dismissed", saved, null);
            return new Outcome(saved, true);
        });
    }

    /**
     * Lists every decision of the business, newest first: the panel hides dismissed pairs and marks approved ones, and
     * F5-09 reads the day and the expectation of each approved rule.
     *
     * @return the decisions
     */
    public List<Decision> list() {
        List<Decision> decisions = transaction.execute(status -> jdbc.query(SELECT + " ORDER BY d.decided_at DESC, d.id DESC", ROW));
        return decisions == null ? List.of() : decisions;
    }

    // --- checks -----------------------------------------------------------------------------------------------

    private static List<UUID> pairOf(List<UUID> productIds) {
        if (productIds == null || productIds.size() != 2 || productIds.contains(null) || productIds.get(0).equals(productIds.get(1))) {
            throw new ComboDecisionException("invalid_pair", "A combo is two different products");
        }
        // Lower-case text order, the one the analytics service and the check of the table use.
        return productIds.stream().sorted((a, b) -> a.toString().compareTo(b.toString())).toList();
    }

    private static Suggestion checked(Suggestion suggestion) {
        boolean valid = suggestion != null && suggestion.suggestedOn() != null && suggestion.lift() != null
                && suggestion.attachRate() != null && suggestion.basketsTogether() != null
                && !suggestion.suggestedOn().isAfter(LocalDate.now(BUSINESS_TIME_ZONE))
                && suggestion.lift().signum() > 0 && suggestion.lift().compareTo(MAX_LIFT) <= 0
                && suggestion.attachRate().signum() >= 0 && suggestion.attachRate().compareTo(BigDecimal.ONE) <= 0
                && suggestion.basketsTogether() >= 1;
        if (!valid) {
            throw new ComboDecisionException("invalid_suggestion",
                    "The suggestion needs its day (not in the future), a lift above 0, an attach rate from 0 to 1 and at least one ticket");
        }
        return new Suggestion(suggestion.suggestedOn(), suggestion.lift().setScale(4, java.math.RoundingMode.HALF_UP),
                suggestion.attachRate().setScale(4, java.math.RoundingMode.HALF_UP), suggestion.basketsTogether());
    }

    private static void requireMargin(ComboMargin margin, long price, int minimum) {
        if (margin.costCents().isEmpty()) {
            throw new ComboDecisionException("unknown_cost",
                    "A product of the combo has no cost, so its margin is unknown: capture it at the register first",
                    Map.of("productIds", margin.productsWithoutCost()));
        }
        if (price >= margin.regularCents()) {
            throw new ComboDecisionException("no_discount", "The combo price must be below the regular price",
                    Map.of("regularPriceCents", margin.regularCents()));
        }
        if (!margin.keepsMargin(price, minimum)) {
            Map<String, Object> detail = new java.util.LinkedHashMap<>();
            detail.put("minMarginBp", minimum);
            margin.lowestPriceCents(minimum).ifPresent(lowest -> detail.put("lowestPriceCents", lowest));
            margin.marginBasisPoints(price).ifPresent(bp -> detail.put("marginBp", bp));
            throw new ComboDecisionException("below_minimum_margin",
                    "At that price the combo is below the minimum margin of the business", detail);
        }
    }

    private static void requireVersion7(UUID id) {
        if (id == null || id.version() != 7) {
            throw new ComboDecisionException("invalid_id", "The id of a decision is a UUIDv7 chosen by the client");
        }
    }

    private static boolean sameApproval(Decision found, List<UUID> pair, Approval approval, Suggestion suggestion) {
        return found.decision().equals("approved") && found.productIds().equals(pair)
                && Objects.equals(found.bundlePriceCents(), approval.bundlePriceCents())
                && Objects.equals(found.validFrom(), approval.validFrom())
                && Objects.equals(found.validUntil(), approval.validUntil())
                && found.suggestion().suggestedOn().equals(suggestion.suggestedOn());
    }

    private static Outcome repeated(Decision found, boolean same) {
        if (!same) {
            throw new ComboDecisionConflictException("The id " + found.id() + " already names another decision");
        }
        return new Outcome(found, false);
    }

    // --- reading ----------------------------------------------------------------------------------------------

    private List<Product> products(List<UUID> pair) {
        Map<UUID, Product> found = jdbc.query("""
                SELECT id, name, unit_price_e4, unit, tax_factor, tax_rate_bp, unit_cost_e6 FROM product
                WHERE id IN (?, ?) AND deleted_at IS NULL AND status = 'active'""", PRODUCT, pair.get(0), pair.get(1))
                .stream().collect(Collectors.toMap(Product::id, Function.identity()));
        List<UUID> missing = pair.stream().filter(id -> !found.containsKey(id)).toList();
        if (!missing.isEmpty()) {
            throw new ComboDecisionException("unknown_product", "The business has no active product " + missing.getFirst(),
                    Map.of("productIds", missing));
        }
        List<Product> products = pair.stream().map(found::get).toList();
        List<UUID> unpriced = products.stream().filter(product -> product.price().e4() == 0).map(Product::id).toList();
        if (!unpriced.isEmpty()) {
            throw new ComboDecisionException("missing_price", "A product of the combo has no price yet",
                    Map.of("productIds", unpriced));
        }
        return products;
    }

    private Optional<Decision> find(UUID id) {
        return jdbc.query(SELECT + " WHERE d.id = ?", ROW, id).stream().findFirst();
    }

    private Integer dismissDays(UUID id) {
        return jdbc.queryForObject("SELECT dismiss_days FROM combo_decision WHERE id = ?", Integer.class, id);
    }

    /** The newest approval of the pair whose rule is still in force, if any. */
    private Optional<UUID> activeApproval(List<UUID> pair) {
        return jdbc.queryForList("""
                SELECT d.id FROM combo_decision d JOIN promotion_rule r ON r.id = d.promotion_rule_id
                WHERE d.product_a = ? AND d.product_b = ? AND d.decision = 'approved' AND r.deleted_at IS NULL""",
                UUID.class, pair.get(0), pair.get(1)).stream().findFirst();
    }

    private static ComboMargin marginOf(List<Product> products) {
        return new ComboMargin(products.stream().map(ComboDecisions::partOf).toList());
    }

    private static ComboMargin.Part partOf(Product product) {
        return new ComboMargin.Part(product.id().toString(), product.price(), new Quantity(COMBO_QUANTITY_MILLI, product.unit()),
                product.taxRate(), product.unitCostE6());
    }

    /** A version 2 rule of the shared contract: one unit of each product at the combo price (ADR 0144). */
    private static ObjectNode definitionOf(List<Product> products, long price, LocalDate validFrom, LocalDate validUntil) {
        ObjectNode definition = JSON.createObjectNode();
        definition.put("schemaVersion", 2).put("name", nameOf(products)).put("active", true).put("priority", COMBO_PRIORITY)
                .put("stackable", false);
        putDay(definition, "validFrom", validFrom);
        putDay(definition, "validUntil", validUntil);
        var ids = definition.putObject("target").put("kind", "products").putArray("productIds");
        products.forEach(product -> ids.add(product.id().toString()));
        definition.putObject("condition").put("minQuantityMilli", 0);
        ObjectNode action = definition.putObject("action").put("type", "bundle_price");
        var items = action.putArray("items");
        products.forEach(product -> items.addObject().put("productId", product.id().toString())
                .put("quantityMilli", COMBO_QUANTITY_MILLI));
        action.put("bundlePriceCents", price);
        return definition;
    }

    private static void putDay(ObjectNode node, String field, LocalDate day) {
        if (day == null) {
            node.putNull(field);
        } else {
            node.put(field, day.toString());
        }
    }

    /**
     * «Combo: Cinta teflón + Tubo PVC 1/2»: the names in Spanish alphabetical order (ties by id), so the same pair always
     * gets the same name whatever the ids, shortened to fit the 120 characters of a rule name.
     *
     * @param products the two products of the combo, in any order
     * @return the rule name the owner sees in the panel and the cashier on the ticket
     */
    static String nameOf(List<Product> products) {
        Collator spanish = Collator.getInstance(Locale.forLanguageTag("es-MX"));
        Comparator<Product> byName = Comparator.comparing(Product::name, spanish);
        String full = "Combo: " + products.stream().sorted(byName.thenComparing(product -> product.id().toString()))
                .map(Product::name).collect(Collectors.joining(" + "));
        if (full.length() <= PromotionRuleParser.MAX_NAME_LENGTH) {
            return full;
        }
        String cut = full.substring(0, PromotionRuleParser.MAX_NAME_LENGTH - 1);
        if (Character.isHighSurrogate(cut.charAt(cut.length() - 1))) {
            cut = cut.substring(0, cut.length() - 1);
        }
        return cut.stripTrailing() + "…";
    }

    private void audit(UUID actorId, String action, Decision decision, Integer minimum) {
        ObjectNode after = JSON.createObjectNode().put("decision", decision.decision());
        var ids = after.putArray("productIds");
        decision.productIds().forEach(id -> ids.add(id.toString()));
        after.put("suggestedOn", decision.suggestion().suggestedOn().toString())
                .put("expectedLift", decision.suggestion().lift())
                .put("expectedAttachRate", decision.suggestion().attachRate())
                .put("expectedBasketsTogether", decision.suggestion().basketsTogether());
        if (decision.bundlePriceCents() != null) {
            after.put("bundlePriceCents", decision.bundlePriceCents()).put("marginBp", decision.marginBp())
                    .put("minMarginBp", minimum).put("ruleId", decision.ruleId().toString());
        }
        if (decision.dismissedUntil() != null) {
            after.put("dismissedUntil", decision.dismissedUntil().toString());
        }
        auditLog.record(new AuditEntry(actorId, action, "combo_decision", decision.id(), null, after.toString()));
    }

    private static Long boxed(OptionalLong value) {
        return value.isPresent() ? value.getAsLong() : null;
    }

    private static final String SELECT = """
            SELECT d.id, d.product_a, d.product_b, d.decision, d.promotion_rule_id, r.deleted_at IS NOT NULL AS rule_removed,
                d.suggested_on, d.expected_lift, d.expected_attach_rate, d.expected_baskets_together, d.bundle_price_cents,
                d.margin_bp, d.valid_from, d.valid_until, d.dismissed_until, d.decided_at
            FROM combo_decision d LEFT JOIN promotion_rule r ON r.id = d.promotion_rule_id""";

    private static final RowMapper<Decision> ROW = (rs, row) -> new Decision(
            rs.getObject("id", UUID.class),
            List.of(rs.getObject("product_a", UUID.class), rs.getObject("product_b", UUID.class)),
            rs.getString("decision"),
            rs.getObject("promotion_rule_id", UUID.class),
            rs.getBoolean("rule_removed"),
            new Suggestion(rs.getObject("suggested_on", LocalDate.class), rs.getBigDecimal("expected_lift"),
                    rs.getBigDecimal("expected_attach_rate"), rs.getInt("expected_baskets_together")),
            rs.getObject("bundle_price_cents", Long.class),
            rs.getObject("margin_bp", Integer.class),
            rs.getObject("valid_from", LocalDate.class),
            rs.getObject("valid_until", LocalDate.class),
            rs.getObject("dismissed_until", LocalDate.class),
            rs.getTimestamp("decided_at").toInstant().toString());

    private static final RowMapper<Product> PRODUCT = (rs, row) -> new Product(
            rs.getObject("id", UUID.class),
            rs.getString("name"),
            new UnitPrice(rs.getLong("unit_price_e4")),
            Unit.fromCode(rs.getString("unit")),
            new TaxRate(TaxFactor.fromCode(rs.getString("tax_factor")), rs.getInt("tax_rate_bp")),
            rs.getObject("unit_cost_e6", Long.class));

    /** A decision the core refuses, with a code the panel shows. */
    public static class ComboDecisionException extends RuntimeException {

        private final String code;
        private final Map<String, Object> detail;

        ComboDecisionException(String code, String message) {
            this(code, message, Map.of());
        }

        ComboDecisionException(String code, String message, Map<String, Object> detail) {
            super(message);
            this.code = code;
            this.detail = Map.copyOf(detail);
        }

        /** @return the code, such as {@code below_minimum_margin} */
        public String code() {
            return code;
        }

        /** @return the figures that explain it, such as the lowest allowed price */
        public Map<String, Object> detail() {
            return detail;
        }
    }

    /** The id already names a different decision. */
    public static class ComboDecisionConflictException extends RuntimeException {

        ComboDecisionConflictException(String message) {
            super(message);
        }
    }
}
