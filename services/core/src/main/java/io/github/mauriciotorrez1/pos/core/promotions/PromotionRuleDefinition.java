package io.github.mauriciotorrez1.pos.core.promotions;

import java.time.LocalDate;
import java.util.List;
import java.util.Objects;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ArrayNode;
import tools.jackson.databind.node.ObjectNode;

/**
 * A promotion as the owner defined it, version 1 (F3-10, ADR 0141). Its id travels beside it. Only
 * {@link PromotionRuleParser} builds one, so every instance passed the checks the register runs too.
 *
 * @param name             what the owner calls it
 * @param active           a paused rule never applies
 * @param priority         0 to 1000; the higher wins
 * @param validFrom        first business day, or {@code null} for since always
 * @param validUntil       last business day, included, or {@code null} for no end
 * @param target           which lines it can apply to
 * @param minQuantityMilli the quantity every line of the same product must add up to, in thousandths of its unit
 * @param action           what it does to each line it wins
 */
public record PromotionRuleDefinition(String name, boolean active, int priority, LocalDate validFrom,
        LocalDate validUntil, Target target, long minQuantityMilli, Action action) {

    /** The only version this core writes and reads. */
    public static final int SCHEMA_VERSION = 1;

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
        node.put("schemaVersion", SCHEMA_VERSION);
        node.put("name", name);
        node.put("active", active);
        node.put("priority", priority);
        node.put("stackable", false);
        node.put("validFrom", validFrom == null ? null : validFrom.toString());
        node.put("validUntil", validUntil == null ? null : validUntil.toString());
        node.set("target", target.toJson());
        node.set("condition", JSON.createObjectNode().put("minQuantityMilli", minQuantityMilli));
        node.set("action", action.toJson());
        return node;
    }

    private static ObjectNode listNode(String kind, String field, List<String> values) {
        ObjectNode node = JSON.createObjectNode().put("kind", kind);
        ArrayNode list = node.putArray(field);
        values.forEach(list::add);
        return node;
    }

    /** Which lines a rule can apply to. Codes and brands are compared exactly. */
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

    /** What a rule does to each line it wins. */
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
}
