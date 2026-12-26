package io.github.mauriciotorrez1.pos.core.promotions;

import java.time.LocalDate;
import java.util.List;
import java.util.Objects;
import java.util.Set;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ArrayNode;
import tools.jackson.databind.node.ObjectNode;

/**
 * A promotion as the owner defined it, version 1 (F3-10, ADR 0141) or 2 (F3-13, ADR 0144). Its id travels beside it.
 * Only {@link PromotionRuleParser} builds one, so every instance passed the checks the register runs too.
 *
 * @param schemaVersion    1 or 2, written back as it came so a rule keeps its version
 * @param name             what the owner calls it
 * @param active           a paused rule never applies
 * @param priority         0 to 1000; the higher wins
 * @param stackable        {@code false}: the line takes no other rule that does not stack; {@code true} (version 2):
 *                         it applies on top, over what the line still costs
 * @param validFrom        first business day, or {@code null} for since always
 * @param validUntil       last business day, included, or {@code null} for no end
 * @param target           which lines it can apply to
 * @param minQuantityMilli the quantity every line of the same product must add up to, in thousandths of its unit
 * @param action           what it does to each line it wins
 * @param couponOnly       {@code true} (version 3 only) when it applies only to a sale whose coupon unlocks it (F3-15,
 *                         ADR 0150); always {@code false} for versions 1 and 2, which never write the field
 */
public record PromotionRuleDefinition(int schemaVersion, String name, boolean active, int priority, boolean stackable,
        LocalDate validFrom, LocalDate validUntil, Target target, long minQuantityMilli, Action action,
        boolean couponOnly) {

    /** The newest version this core reads; it reads versions 1 and 2 too. */
    public static final int SCHEMA_VERSION = 3;

    private static final JsonMapper JSON = JsonMapper.builder().build();

    /** Checks that every part is present. */
    public PromotionRuleDefinition {
        Objects.requireNonNull(name, "name");
        Objects.requireNonNull(target, "target");
        Objects.requireNonNull(action, "action");
    }

    /**
     * Tells whether the rule is in force on a business day.
     *
     * @param businessDate the day of the sale in the time zone of the business
     * @return {@code true} when it is active and the day is inside its range
     */
    public boolean isInForceOn(LocalDate businessDate) {
        return active
                && (validFrom == null || !businessDate.isBefore(validFrom))
                && (validUntil == null || !businessDate.isAfter(validUntil));
    }

    /**
     * Writes the definition as the contract shapes it, always with the same fields, so two equal definitions are
     * the same JSON whatever order or number format they arrived with.
     *
     * @return the canonical JSON object
     */
    public ObjectNode toJson() {
        ObjectNode node = JSON.createObjectNode();
        node.put("schemaVersion", schemaVersion);
        node.put("name", name);
        node.put("active", active);
        node.put("priority", priority);
        node.put("stackable", stackable);
        node.put("validFrom", validFrom == null ? null : validFrom.toString());
        node.put("validUntil", validUntil == null ? null : validUntil.toString());
        node.set("target", target.toJson());
        node.set("condition", JSON.createObjectNode().put("minQuantityMilli", minQuantityMilli));
        node.set("action", action.toJson());
        if (schemaVersion == 3) {
            node.put("couponOnly", couponOnly);
        }
        return node;
    }

    private static ObjectNode listNode(String kind, String field, List<String> values) {
        ObjectNode node = JSON.createObjectNode().put("kind", kind);
        ArrayNode list = node.putArray(field);
        values.forEach(list::add);
        return node;
    }

    /**
     * Tells whether the action acts on a group of lines (3x2, combo, a discount on the sale), whose discount is spread
     * over them, rather than on each line on its own.
     *
     * @return {@code true} for buy_x_pay_y, bundle_price and the discounts on the sale
     */
    public boolean isGroup() {
        return action instanceof BuyXPayY || action instanceof BundlePrice || action instanceof OrderPercentOff
                || action instanceof OrderAmountOff;
    }

    /** The actions that may stack: those that take something off what the line already costs. */
    static final Set<Class<? extends Action>> STACKABLE_ACTIONS =
            Set.of(PercentOff.class, AmountOff.class, OrderPercentOff.class, OrderAmountOff.class);

    /** Which lines a rule can apply to. Codes and brands are compared exactly; {@link All} arrives with version 2. */
    public sealed interface Target {

        /**
         * Tells whether a line is one of the target.
         *
         * @param line the line of the sale
         * @return {@code true} when the rule may apply to it
         */
        boolean matches(PromotionLine line);

        /**
         * Writes the target as the contract shapes it.
         *
         * @return the JSON object
         */
        JsonNode toJson();
    }

    /**
     * Some products, by id.
     *
     * @param productIds the ids, lower case, as the register writes them
     */
    public record Products(List<String> productIds) implements Target {

        /** Copies the list so it cannot change afterwards. */
        public Products {
            productIds = List.copyOf(productIds);
        }

        @Override
        public boolean matches(PromotionLine line) {
            return productIds.contains(line.productId());
        }

        @Override
        public JsonNode toJson() {
            return listNode("products", "productIds", productIds);
        }
    }

    /**
     * Every product of some categories.
     *
     * @param categoryCodes the codes, compared exactly
     */
    public record Categories(List<String> categoryCodes) implements Target {

        /** Copies the list so it cannot change afterwards. */
        public Categories {
            categoryCodes = List.copyOf(categoryCodes);
        }

        @Override
        public boolean matches(PromotionLine line) {
            return line.categoryCode() != null && categoryCodes.contains(line.categoryCode());
        }

        @Override
        public JsonNode toJson() {
            return listNode("categories", "categoryCodes", categoryCodes);
        }
    }

    /**
     * Every product of some brands.
     *
     * @param brands the brands, compared exactly
     */
    public record Brands(List<String> brands) implements Target {

        /** Copies the list so it cannot change afterwards. */
        public Brands {
            brands = List.copyOf(brands);
        }

        @Override
        public boolean matches(PromotionLine line) {
            return line.brand() != null && brands.contains(line.brand());
        }

        @Override
        public JsonNode toJson() {
            return listNode("brands", "brands", brands);
        }
    }

    /** Every line that promotions may touch (version 2). */
    public record All() implements Target {

        @Override
        public boolean matches(PromotionLine line) {
            return true;
        }

        @Override
        public JsonNode toJson() {
            return JSON.createObjectNode().put("kind", "all");
        }
    }

    /** What a rule does: to each line on its own, or to a group of lines (ADR 0144). */
    public sealed interface Action {

        /**
         * Writes the action as the contract shapes it.
         *
         * @return the JSON object
         */
        JsonNode toJson();
    }

    /**
     * A percentage off the line amount.
     *
     * @param percentBp basis points, 1 to 10000: 10 % is 1000
     */
    public record PercentOff(int percentBp) implements Action {

        @Override
        public JsonNode toJson() {
            return JSON.createObjectNode().put("type", "percent_off").put("percentBp", percentBp);
        }
    }

    /**
     * An amount off each base unit, never more than the line.
     *
     * @param amountPerUnitE4 with the scale of a unit price (ADR 0011): $20.00 is 200000
     */
    public record AmountOff(long amountPerUnitE4) implements Action {

        @Override
        public JsonNode toJson() {
            return JSON.createObjectNode().put("type", "amount_off").put("amountPerUnitE4", amountPerUnitE4);
        }
    }

    /**
     * A new unit price; one that is not lower than the current price is no promotion.
     *
     * @param unitPriceE4 with the scale of a unit price (ADR 0011)
     */
    public record PriceOverride(long unitPriceE4) implements Action {

        @Override
        public JsonNode toJson() {
            return JSON.createObjectNode().put("type", "price_override").put("unitPriceE4", unitPriceE4);
        }
    }

    /**
     * A step of a volume price.
     *
     * @param minQuantityMilli from this quantity of the product on
     * @param unitPriceE4      each base unit costs this (ADR 0011)
     */
    public record VolumeTier(long minQuantityMilli, long unitPriceE4) {
    }

    /**
     * A unit price that drops with the quantity of the product in the sale.
     *
     * @param tiers each step asks for more and charges less than the one before
     */
    public record VolumePrice(List<VolumeTier> tiers) implements Action {

        /** Copies the list so it cannot change afterwards. */
        public VolumePrice {
            tiers = List.copyOf(tiers);
        }

        @Override
        public JsonNode toJson() {
            ObjectNode node = JSON.createObjectNode().put("type", "volume_price");
            ArrayNode list = node.putArray("tiers");
            tiers.forEach(tier -> list.addObject().put("minQuantityMilli", tier.minQuantityMilli())
                    .put("unitPriceE4", tier.unitPriceE4()));
            return node;
        }
    }

    /**
     * Buy X, pay Y: in each group of {@code buyQuantity} whole units, the dearest first, the last ones are free.
     *
     * @param buyQuantity the size of a group, 2 to 1000
     * @param payQuantity the units of a group that pay, fewer than {@code buyQuantity}
     */
    public record BuyXPayY(int buyQuantity, int payQuantity) implements Action {

        @Override
        public JsonNode toJson() {
            return JSON.createObjectNode().put("type", "buy_x_pay_y").put("buyQuantity", buyQuantity)
                    .put("payQuantity", payQuantity);
        }
    }

    /**
     * A product of a combo.
     *
     * @param productId     the product, lower case
     * @param quantityMilli how much of it one combo takes
     */
    public record BundleItem(String productId, long quantityMilli) {
    }

    /**
     * A combo: one set of these quantities costs {@code bundlePriceCents}, VAT included.
     *
     * @param items            two or more products, each once
     * @param bundlePriceCents the price of one set
     */
    public record BundlePrice(List<BundleItem> items, long bundlePriceCents) implements Action {

        /** Copies the list so it cannot change afterwards. */
        public BundlePrice {
            items = List.copyOf(items);
        }

        @Override
        public JsonNode toJson() {
            ObjectNode node = JSON.createObjectNode().put("type", "bundle_price");
            ArrayNode list = node.putArray("items");
            items.forEach(item -> list.addObject().put("productId", item.productId()).put("quantityMilli", item.quantityMilli()));
            node.put("bundlePriceCents", bundlePriceCents);
            return node;
        }
    }

    /**
     * A percentage off what the lines of the target add up to, once they reach a minimum.
     *
     * @param percentBp     basis points, 1 to 10000
     * @param minOrderCents what the lines must add up to first
     */
    public record OrderPercentOff(int percentBp, long minOrderCents) implements Action {

        @Override
        public JsonNode toJson() {
            return JSON.createObjectNode().put("type", "order_percent_off").put("percentBp", percentBp)
                    .put("minOrderCents", minOrderCents);
        }
    }

    /**
     * An amount off what the lines of the target add up to, never more, once they reach a minimum.
     *
     * @param amountCents   the discount
     * @param minOrderCents what the lines must add up to first
     */
    public record OrderAmountOff(long amountCents, long minOrderCents) implements Action {

        @Override
        public JsonNode toJson() {
            return JSON.createObjectNode().put("type", "order_amount_off").put("amountCents", amountCents)
                    .put("minOrderCents", minOrderCents);
        }
    }
}
