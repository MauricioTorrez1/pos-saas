package io.github.mauriciotorrez1.pos.core.promotions;

import io.github.mauriciotorrez1.pos.core.promotions.PromotionRuleDefinition.Action;
import io.github.mauriciotorrez1.pos.core.promotions.PromotionRuleDefinition.AmountOff;
import io.github.mauriciotorrez1.pos.core.promotions.PromotionRuleDefinition.Brands;
import io.github.mauriciotorrez1.pos.core.promotions.PromotionRuleDefinition.Categories;
import io.github.mauriciotorrez1.pos.core.promotions.PromotionRuleDefinition.PercentOff;
import io.github.mauriciotorrez1.pos.core.promotions.PromotionRuleDefinition.PriceOverride;
import io.github.mauriciotorrez1.pos.core.promotions.PromotionRuleDefinition.Products;
import io.github.mauriciotorrez1.pos.core.promotions.PromotionRuleDefinition.Target;
import java.math.BigDecimal;
import java.time.DateTimeException;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.function.Predicate;
import java.util.regex.Pattern;
import tools.jackson.databind.JsonNode;

/**
 * Checks a promotion definition, version 1, exactly as the register does in {@code promotion-rule.ts}: the same checks
 * in the same order, so both give the same {@link PromotionErrorCode} for the same definition (ADR 0141).
 */
public final class PromotionRuleParser {

    /** The highest priority. */
    public static final int MAX_PRIORITY = 1_000;
    /** The longest name, in UTF-16 units as Java and JavaScript count them. */
    public static final int MAX_NAME_LENGTH = 120;
    /** The longest category code or brand. */
    public static final int MAX_CODE_LENGTH = 60;
    /** The most products one rule can name. */
    public static final int MAX_PRODUCTS = 500;
    /** The most categories or brands one rule can name. */
    public static final int MAX_CODES = 100;
    /** The largest minimum quantity, amount off or new price a rule may carry. */
    public static final long MAX_RULE_VALUE = 1_000_000_000_000L;

    private static final List<String> RULE_FIELDS = List.of("schemaVersion", "name", "active", "priority",
            "stackable", "validFrom", "validUntil", "target", "condition", "action");
    private static final Pattern UUID_V7 =
            Pattern.compile("^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$");
    private static final Pattern BUSINESS_DATE = Pattern.compile("^20[0-9]{2}-[0-9]{2}-[0-9]{2}$");

    private PromotionRuleParser() {
    }

    /**
     * Checks a definition and reads it.
     *
     * @param definition the parsed JSON, from the API, the database or a shared case
     * @return the definition, typed
     * @throws PromotionException with the first problem found: the shape, the version, then each field in schema order
     */
    public static PromotionRuleDefinition parse(JsonNode definition) {
        if (definition == null || !definition.isObject()) {
            throw fail(PromotionErrorCode.INVALID_RULE, "a definition is a JSON object");
        }
        Long version = integer(definition.get("schemaVersion"));
        if (version == null || version != PromotionRuleDefinition.SCHEMA_VERSION) {
            throw fail(PromotionErrorCode.UNSUPPORTED_VERSION, "this core knows version 1 of the promotion rules");
        }
        if (!hasExactly(definition, RULE_FIELDS)) {
            throw fail(PromotionErrorCode.INVALID_RULE, "a definition has exactly " + String.join(", ", RULE_FIELDS));
        }
        String name = cleanText(definition.get("name"), MAX_NAME_LENGTH);
        if (name == null) {
            throw fail(PromotionErrorCode.INVALID_NAME,
                    "a name has 1 to " + MAX_NAME_LENGTH + " characters and no space at either end");
        }
        if (!definition.get("active").isBoolean()) {
            throw fail(PromotionErrorCode.INVALID_RULE, "active is true or false");
        }
        Long priority = integerBetween(definition.get("priority"), 0, MAX_PRIORITY);
        if (priority == null) {
            throw fail(PromotionErrorCode.INVALID_PRIORITY, "a priority is a whole number from 0 to " + MAX_PRIORITY);
        }
        JsonNode stackable = definition.get("stackable");
        if (!stackable.isBoolean()) {
            throw fail(PromotionErrorCode.INVALID_RULE, "stackable is true or false");
        }
        if (stackable.booleanValue()) {
            throw fail(PromotionErrorCode.STACKING_NOT_SUPPORTED, "version 1 applies one rule per line");
        }
        LocalDate validFrom = day(definition.get("validFrom"));
        LocalDate validUntil = day(definition.get("validUntil"));
        if (validFrom != null && validUntil != null && validUntil.isBefore(validFrom)) {
            throw fail(PromotionErrorCode.INVALID_VALIDITY, "validUntil comes before validFrom");
        }
        Target target = target(definition.get("target"));
        long minQuantityMilli = condition(definition.get("condition"));
        Action action = action(definition.get("action"));
        return new PromotionRuleDefinition(name, definition.get("active").booleanValue(), priority.intValue(),
                validFrom, validUntil, target, minQuantityMilli, action);
    }

    /**
     * Tells whether a text is a real business day written {@code YYYY-MM-DD} between 2000 and 2099.
     *
     * @param text the candidate
     * @return the day, or {@code null} when it is not one
     */
    static LocalDate businessDate(String text) {
        if (text == null || !BUSINESS_DATE.matcher(text).matches()) {
            return null;
        }
        try {
            return LocalDate.of(Integer.parseInt(text.substring(0, 4)), Integer.parseInt(text.substring(5, 7)),
                    Integer.parseInt(text.substring(8, 10)));
        } catch (DateTimeException notADay) {
            return null;
        }
    }

    private static LocalDate day(JsonNode node) {
        if (node.isNull()) {
            return null;
        }
        LocalDate day = node.isString() ? businessDate(node.asString()) : null;
        if (day == null) {
            throw fail(PromotionErrorCode.INVALID_VALIDITY,
                    "validFrom and validUntil must be real days written YYYY-MM-DD, or null");
        }
        return day;
    }

    private static Target target(JsonNode node) {
        Predicate<JsonNode> isCode = item -> cleanText(item, MAX_CODE_LENGTH) != null;
        String kind = node.isObject() && node.has("kind") && node.get("kind").isString() ? node.get("kind").asString() : "";
        if (kind.equals("products") && hasExactly(node, List.of("kind", "productIds"))) {
            return new Products(list(node.get("productIds"), MAX_PRODUCTS,
                    item -> item.isString() && UUID_V7.matcher(item.asString()).matches()));
        }
        if (kind.equals("categories") && hasExactly(node, List.of("kind", "categoryCodes"))) {
            return new Categories(list(node.get("categoryCodes"), MAX_CODES, isCode));
        }
        if (kind.equals("brands") && hasExactly(node, List.of("kind", "brands"))) {
            return new Brands(list(node.get("brands"), MAX_CODES, isCode));
        }
        throw fail(PromotionErrorCode.INVALID_TARGET,
                "a target is products, categories or brands, each with its list and nothing else");
    }

    private static List<String> list(JsonNode node, int maxItems, Predicate<JsonNode> isItem) {
        if (!node.isArray() || node.isEmpty() || node.size() > maxItems) {
            throw fail(PromotionErrorCode.INVALID_TARGET, "a target needs 1 to " + maxItems + " valid entries");
        }
        List<String> values = new ArrayList<>(node.size());
        for (JsonNode item : node.values()) {
            if (!isItem.test(item)) {
                throw fail(PromotionErrorCode.INVALID_TARGET, "a target needs 1 to " + maxItems + " valid entries");
            }
            values.add(item.asString());
        }
        if (new HashSet<>(values).size() != values.size()) {
            throw fail(PromotionErrorCode.INVALID_TARGET, "a target names the same entry twice");
        }
        return values;
    }

    private static long condition(JsonNode node) {
        Long minimum = node.isObject() && hasExactly(node, List.of("minQuantityMilli"))
                ? integerBetween(node.get("minQuantityMilli"), 0, MAX_RULE_VALUE)
                : null;
        if (minimum == null) {
            throw fail(PromotionErrorCode.INVALID_CONDITION,
                    "the condition is only minQuantityMilli, from 0 to " + MAX_RULE_VALUE);
        }
        return minimum;
    }

    private static Action action(JsonNode node) {
        String type = node.isObject() && node.has("type") && node.get("type").isString() ? node.get("type").asString() : "";
        return switch (type) {
            case "percent_off" -> new PercentOff((int) actionValue(node, "percentBp", 1, 10_000));
            case "amount_off" -> new AmountOff(actionValue(node, "amountPerUnitE4", 1, MAX_RULE_VALUE));
            case "price_override" -> new PriceOverride(actionValue(node, "unitPriceE4", 0, MAX_RULE_VALUE));
            default -> throw fail(PromotionErrorCode.UNKNOWN_ACTION,
                    "version 1 knows percent_off, amount_off and price_override");
        };
    }

    private static long actionValue(JsonNode node, String field, long min, long max) {
        Long value = hasExactly(node, List.of("type", field)) ? integerBetween(node.get(field), min, max) : null;
        if (value == null) {
            throw fail(PromotionErrorCode.INVALID_ACTION_VALUE,
                    node.get("type").asString() + " needs only " + field + ", from " + min + " to " + max);
        }
        return value;
    }

    private static boolean hasExactly(JsonNode node, List<String> fields) {
        return node.size() == fields.size() && fields.stream().allMatch(node::has);
    }

    /**
     * Reads a whole number the way JavaScript does: {@code 10.0} is 10, {@code 1.5} is not a whole number.
     */
    private static Long integer(JsonNode node) {
        if (node == null || !node.isNumber()) {
            return null;
        }
        if (node.isIntegralNumber()) {
            return node.canConvertToLong() ? node.longValue() : null;
        }
        BigDecimal value = node.decimalValue();
        if (value.signum() != 0 && value.stripTrailingZeros().scale() > 0) {
            return null;
        }
        try {
            return value.longValueExact();
        } catch (ArithmeticException tooLarge) {
            return null;
        }
    }

    private static Long integerBetween(JsonNode node, long min, long max) {
        Long value = integer(node);
        return value != null && value >= min && value <= max ? value : null;
    }

    /**
     * Reads a clean text: 1 to {@code maxLength} UTF-16 units, no control characters, no space at either end.
     */
    private static String cleanText(JsonNode node, int maxLength) {
        if (node == null || !node.isString()) {
            return null;
        }
        String text = node.asString();
        if (text.isEmpty() || text.length() > maxLength) {
            return null;
        }
        for (int index = 0; index < text.length(); index++) {
            if (text.charAt(index) < 0x20) {
                return null;
            }
        }
        return text.charAt(0) != ' ' && text.charAt(text.length() - 1) != ' ' ? text : null;
    }

    private static PromotionException fail(PromotionErrorCode code, String message) {
        return new PromotionException(code, message);
    }
}
