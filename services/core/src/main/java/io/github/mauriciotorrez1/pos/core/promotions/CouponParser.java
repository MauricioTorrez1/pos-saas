package io.github.mauriciotorrez1.pos.core.promotions;

import io.github.mauriciotorrez1.pos.core.promotions.CouponDefinition.AmountOff;
import io.github.mauriciotorrez1.pos.core.promotions.CouponDefinition.Benefit;
import io.github.mauriciotorrez1.pos.core.promotions.CouponDefinition.PercentOff;
import io.github.mauriciotorrez1.pos.core.promotions.CouponDefinition.UnlockRule;
import io.github.mauriciotorrez1.pos.core.promotions.CouponDefinition.Usage;
import java.time.LocalDate;
import java.util.List;
import java.util.regex.Pattern;
import tools.jackson.databind.JsonNode;

/**
 * Checks a coupon definition exactly as {@code parseCoupon} does in TypeScript: the same checks in the same order, so
 * both give the same {@link CouponErrorCode} for the same definition (F3-15, ADR 0150).
 */
public final class CouponParser {

    /** The largest total limit of a coupon. */
    public static final int MAX_REDEMPTIONS = 1_000_000;
    /** The largest limit per customer. */
    public static final int MAX_PER_BUYER = 1_000;

    private static final List<String> COUPON_FIELDS = List.of("schemaVersion", "code", "name", "active", "usage",
            "validFrom", "validUntil", "maxRedemptions", "maxPerBuyer", "benefit");
    private static final Pattern CODE = Pattern.compile("^[A-Z0-9][A-Z0-9-]{2,23}$");
    private static final Pattern UUID_V7 =
            Pattern.compile("^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$");

    private CouponParser() {
    }

    /**
     * Checks a definition and reads it.
     *
     * @param definition the parsed JSON, from the API, the database or a shared case
     * @return the definition, typed
     * @throws CouponException with the first problem found: the shape, the version, then each field in schema order,
     *                         and last the limits of a single-use coupon
     */
    public static CouponDefinition parse(JsonNode definition) {
        if (definition == null || !definition.isObject()) {
            throw fail(CouponErrorCode.INVALID_COUPON, "a coupon is a JSON object");
        }
        Long version = PromotionRuleParser.integer(definition.get("schemaVersion"));
        if (version == null || version != CouponDefinition.SCHEMA_VERSION) {
            throw fail(CouponErrorCode.UNSUPPORTED_VERSION, "this core knows version 1 of the coupons");
        }
        if (!PromotionRuleParser.hasExactly(definition, COUPON_FIELDS)) {
            throw fail(CouponErrorCode.INVALID_COUPON, "a coupon has exactly " + String.join(", ", COUPON_FIELDS));
        }
        JsonNode code = definition.get("code");
        if (!code.isString() || !CODE.matcher(code.asString()).matches()) {
            throw fail(CouponErrorCode.INVALID_CODE,
                    "a code has 3 to 24 of A-Z, 0-9 and -, and starts with a letter or a digit");
        }
        String name = PromotionRuleParser.cleanText(definition.get("name"), PromotionRuleParser.MAX_NAME_LENGTH);
        if (name == null) {
            throw fail(CouponErrorCode.INVALID_NAME, "a name has 1 to " + PromotionRuleParser.MAX_NAME_LENGTH
                    + " characters and no space at either end");
        }
        if (!definition.get("active").isBoolean()) {
            throw fail(CouponErrorCode.INVALID_COUPON, "active is true or false");
        }
        Usage usage = usage(definition.get("usage"));
        LocalDate validFrom = day(definition.get("validFrom"));
        LocalDate validUntil = day(definition.get("validUntil"));
        if (validFrom != null && validUntil != null && validUntil.isBefore(validFrom)) {
            throw fail(CouponErrorCode.INVALID_VALIDITY, "validUntil comes before validFrom");
        }
        Integer maxRedemptions = limit(definition.get("maxRedemptions"), MAX_REDEMPTIONS);
        Integer maxPerBuyer = limit(definition.get("maxPerBuyer"), MAX_PER_BUYER);
        Benefit benefit = benefit(definition.get("benefit"));
        if (usage == Usage.SINGLE_USE && (maxRedemptions != null || maxPerBuyer != null)) {
            throw fail(CouponErrorCode.INVALID_LIMIT, "a single-use coupon is used once, so it has no other limit");
        }
        return new CouponDefinition(code.asString(), name, definition.get("active").booleanValue(), usage, validFrom,
                validUntil, maxRedemptions, maxPerBuyer, benefit);
    }

    /**
     * Turns what a cashier typed into the form codes are stored in, as {@code normalizeCouponCode} does: no spaces or
     * tabs at the ends and Latin letters in capitals.
     *
     * @param typed the code as it was typed
     * @return the code to look up
     */
    public static String normalize(String typed) {
        String trimmed = typed.replaceAll("^[ \\t]+|[ \\t]+$", "");
        StringBuilder upper = new StringBuilder(trimmed.length());
        for (int index = 0; index < trimmed.length(); index++) {
            char letter = trimmed.charAt(index);
            upper.append(letter >= 'a' && letter <= 'z' ? (char) (letter - ('a' - 'A')) : letter);
        }
        return upper.toString();
    }

    private static Usage usage(JsonNode node) {
        if (node.isString() && node.asString().equals("single_use")) {
            return Usage.SINGLE_USE;
        }
        if (node.isString() && node.asString().equals("multi_use")) {
            return Usage.MULTI_USE;
        }
        throw fail(CouponErrorCode.INVALID_USAGE, "usage is single_use or multi_use");
    }

    private static LocalDate day(JsonNode node) {
        if (node.isNull()) {
            return null;
        }
        LocalDate day = node.isString() ? PromotionRuleParser.businessDate(node.asString()) : null;
        if (day == null) {
            throw fail(CouponErrorCode.INVALID_VALIDITY,
                    "validFrom and validUntil must be real days written YYYY-MM-DD, or null");
        }
        return day;
    }

    private static Integer limit(JsonNode node, int max) {
        if (node.isNull()) {
            return null;
        }
        Long value = PromotionRuleParser.integerBetween(node, 1, max);
        if (value == null) {
            throw fail(CouponErrorCode.INVALID_LIMIT, "a limit is a whole number from 1 to " + max + ", or null");
        }
        return value.intValue();
    }

    private static Benefit benefit(JsonNode node) {
        if (node == null || !node.isObject()) {
            throw fail(CouponErrorCode.INVALID_BENEFIT, "a benefit is an object");
        }
        String kind = node.has("kind") && node.get("kind").isString() ? node.get("kind").asString() : "";
        if (kind.equals("rule") && PromotionRuleParser.hasExactly(node, List.of("kind", "ruleId"))
                && node.get("ruleId").isString() && UUID_V7.matcher(node.get("ruleId").asString()).matches()) {
            return new UnlockRule(node.get("ruleId").asString());
        }
        if (kind.equals("percent_off") && PromotionRuleParser.hasExactly(node, List.of("kind", "percentBp", "minOrderCents"))) {
            Long percent = PromotionRuleParser.integerBetween(node.get("percentBp"), 1, 10_000);
            Long minimum = PromotionRuleParser.integerBetween(node.get("minOrderCents"), 0, PromotionRuleParser.MAX_RULE_VALUE);
            if (percent != null && minimum != null) {
                return new PercentOff(percent.intValue(), minimum);
            }
        }
        if (kind.equals("amount_off") && PromotionRuleParser.hasExactly(node, List.of("kind", "amountCents", "minOrderCents"))) {
            Long amount = PromotionRuleParser.integerBetween(node.get("amountCents"), 1, PromotionRuleParser.MAX_RULE_VALUE);
            Long minimum = PromotionRuleParser.integerBetween(node.get("minOrderCents"), 0, PromotionRuleParser.MAX_RULE_VALUE);
            if (amount != null && minimum != null) {
                return new AmountOff(amount, minimum);
            }
        }
        throw fail(CouponErrorCode.INVALID_BENEFIT,
                "a benefit is a rule id, a percent from 1 to 10000 basis points or an amount, with its minimum");
    }

    private static CouponException fail(CouponErrorCode code, String message) {
        return new CouponException(code, message);
    }
}
