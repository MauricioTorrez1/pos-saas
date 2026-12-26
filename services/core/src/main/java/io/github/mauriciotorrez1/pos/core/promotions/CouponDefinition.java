package io.github.mauriciotorrez1.pos.core.promotions;

import java.time.LocalDate;
import java.util.Objects;
import java.util.UUID;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ObjectNode;

/**
 * A coupon as the owner defined it (F3-15, ADR 0150). Its id travels beside it. The TypeScript twin is
 * {@code coupon.ts} in {@code packages/promotions}.
 *
 * @param code           what the customer says at the register: 3 to 24 of {@code A-Z}, {@code 0-9} and {@code -}
 * @param name           what the owner calls it
 * @param active         a paused coupon is refused
 * @param usage          one sale ever, or many up to its limits
 * @param validFrom      first business day, or {@code null} for since always
 * @param validUntil     last business day, included, or {@code null} for no end
 * @param maxRedemptions how many sales may use it, or {@code null} for no limit; {@code null} for a single-use coupon
 * @param maxPerBuyer    how many sales of one customer may use it, or {@code null}; {@code null} for a single-use coupon
 * @param benefit        what it gives
 */
public record CouponDefinition(String code, String name, boolean active, Usage usage, LocalDate validFrom,
        LocalDate validUntil, Integer maxRedemptions, Integer maxPerBuyer, Benefit benefit) {

    /** The only version of the coupons this core reads. */
    public static final int SCHEMA_VERSION = 1;
    /** The priority of the rule of a coupon: the lowest, so it is the last of the rules that stack at its level. */
    static final int RULE_PRIORITY = 0;

    private static final JsonMapper JSON = JsonMapper.builder().build();

    /** Checks that every part is present. */
    public CouponDefinition {
        Objects.requireNonNull(code, "code");
        Objects.requireNonNull(name, "name");
        Objects.requireNonNull(usage, "usage");
        Objects.requireNonNull(benefit, "benefit");
    }

    /** How many times a coupon may be used. */
    public enum Usage {
        /** One sale ever, and only with internet. */
        SINGLE_USE,
        /** Many sales, up to its limits if it has any. */
        MULTI_USE;

        /**
         * Returns the usage as the contract writes it.
         *
         * @return {@code single_use} or {@code multi_use}
         */
        public String wireName() {
            return this == SINGLE_USE ? "single_use" : "multi_use";
        }
    }

    /**
     * How many sales may use the coupon in total.
     *
     * @return the limit, 1 for a single-use coupon, or {@code null} for none
     */
    public Integer totalLimit() {
        return usage == Usage.SINGLE_USE ? Integer.valueOf(1) : maxRedemptions;
    }

    /**
     * Tells whether a register may accept the coupon without internet: only one of many uses without limits, because
     * only the core can count a limit across registers.
     *
     * @return {@code true} when it may be used offline once a register validated it online
     */
    public boolean isOfflineEligible() {
        return usage == Usage.MULTI_USE && maxRedemptions == null && maxPerBuyer == null;
    }

    /**
     * Tells whether the coupon may be used on a business day, paused or not.
     *
     * @param businessDate the day of the sale in the time zone of the business
     * @return {@code true} when the day is inside its range
     */
    public boolean coversDay(LocalDate businessDate) {
        return (validFrom == null || !businessDate.isBefore(validFrom))
                && (validUntil == null || !businessDate.isAfter(validUntil));
    }

    /**
     * The rule a coupon of a percent or an amount becomes (ADR 0150): a discount on the whole sale that stacks, so it
     * applies after the automatic promotions over what the sale still costs. Its id is the id of the coupon.
     *
     * @param couponId the id of the coupon
     * @return the definition of the rule, or {@code null} for a coupon that unlocks a rule of its own
     */
    public ObjectNode promotionRule(UUID couponId) {
        Objects.requireNonNull(couponId, "couponId");
        ObjectNode action = switch (benefit) {
            case UnlockRule unlock -> null;
            case PercentOff percent -> JSON.createObjectNode().put("type", "order_percent_off")
                    .put("percentBp", percent.percentBp()).put("minOrderCents", percent.minOrderCents());
            case AmountOff amount -> JSON.createObjectNode().put("type", "order_amount_off")
                    .put("amountCents", amount.amountCents()).put("minOrderCents", amount.minOrderCents());
        };
        if (action == null) {
            return null;
        }
        ObjectNode rule = JSON.createObjectNode()
                .put("schemaVersion", 2)
                .put("name", "Cupón " + code)
                .put("active", true)
                .put("priority", RULE_PRIORITY)
                .put("stackable", true)
                .putNull("validFrom")
                .putNull("validUntil");
        rule.set("target", JSON.createObjectNode().put("kind", "all"));
        rule.set("condition", JSON.createObjectNode().put("minQuantityMilli", 0));
        rule.set("action", action);
        return rule;
    }

    /**
     * Writes the definition as the contract shapes it, always with the same fields.
     *
     * @return the canonical JSON object
     */
    public ObjectNode toJson() {
        ObjectNode node = JSON.createObjectNode()
                .put("schemaVersion", SCHEMA_VERSION)
                .put("code", code)
                .put("name", name)
                .put("active", active)
                .put("usage", usage.wireName())
                .put("validFrom", validFrom == null ? null : validFrom.toString())
                .put("validUntil", validUntil == null ? null : validUntil.toString())
                .put("maxRedemptions", maxRedemptions)
                .put("maxPerBuyer", maxPerBuyer);
        node.set("benefit", benefit.toJson());
        return node;
    }

    /** What a coupon gives. */
    public sealed interface Benefit {

        /**
         * Writes the benefit as the contract shapes it.
         *
         * @return the JSON object
         */
        JsonNode toJson();
    }

    /**
     * Unlocks a rule of version 3 marked {@code couponOnly}.
     *
     * @param ruleId the rule, a UUIDv7
     */
    public record UnlockRule(String ruleId) implements Benefit {

        @Override
        public JsonNode toJson() {
            return JSON.createObjectNode().put("kind", "rule").put("ruleId", ruleId);
        }
    }

    /**
     * A percentage off the sale.
     *
     * @param percentBp     1 to 10000 basis points
     * @param minOrderCents what the sale must still cost for it to apply
     */
    public record PercentOff(int percentBp, long minOrderCents) implements Benefit {

        @Override
        public JsonNode toJson() {
            return JSON.createObjectNode().put("kind", "percent_off").put("percentBp", percentBp)
                    .put("minOrderCents", minOrderCents);
        }
    }

    /**
     * An amount off the sale, never more than it costs.
     *
     * @param amountCents   what it takes off
     * @param minOrderCents what the sale must still cost for it to apply
     */
    public record AmountOff(long amountCents, long minOrderCents) implements Benefit {

        @Override
        public JsonNode toJson() {
            return JSON.createObjectNode().put("kind", "amount_off").put("amountCents", amountCents)
                    .put("minOrderCents", minOrderCents);
        }
    }
}
