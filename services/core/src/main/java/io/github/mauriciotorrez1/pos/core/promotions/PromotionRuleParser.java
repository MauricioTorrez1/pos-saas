package io.github.mauriciotorrez1.pos.core.promotions;

import io.github.mauriciotorrez1.pos.core.promotions.PromotionRuleDefinition.Action;
import io.github.mauriciotorrez1.pos.core.promotions.PromotionRuleDefinition.All;
import io.github.mauriciotorrez1.pos.core.promotions.PromotionRuleDefinition.AmountOff;
import io.github.mauriciotorrez1.pos.core.promotions.PromotionRuleDefinition.Brands;
import io.github.mauriciotorrez1.pos.core.promotions.PromotionRuleDefinition.BundleItem;
import io.github.mauriciotorrez1.pos.core.promotions.PromotionRuleDefinition.BundlePrice;
import io.github.mauriciotorrez1.pos.core.promotions.PromotionRuleDefinition.BuyXPayY;
import io.github.mauriciotorrez1.pos.core.promotions.PromotionRuleDefinition.Categories;
import io.github.mauriciotorrez1.pos.core.promotions.PromotionRuleDefinition.OrderAmountOff;
import io.github.mauriciotorrez1.pos.core.promotions.PromotionRuleDefinition.OrderPercentOff;
import io.github.mauriciotorrez1.pos.core.promotions.PromotionRuleDefinition.PercentOff;
import io.github.mauriciotorrez1.pos.core.promotions.PromotionRuleDefinition.PriceOverride;
import io.github.mauriciotorrez1.pos.core.promotions.PromotionRuleDefinition.Products;
import io.github.mauriciotorrez1.pos.core.promotions.PromotionRuleDefinition.Target;
import io.github.mauriciotorrez1.pos.core.promotions.PromotionRuleDefinition.VolumePrice;
import io.github.mauriciotorrez1.pos.core.promotions.PromotionRuleDefinition.VolumeTier;
import java.math.BigDecimal;
import java.time.DateTimeException;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.function.Predicate;
import java.util.regex.Pattern;
import tools.jackson.databind.JsonNode;

/**
 * Checks a promotion definition, version 1, 2 or 3, exactly as the register does in {@code promotion-rule.ts}: the same
 * checks in the same order, so both give the same {@link PromotionErrorCode} for the same definition (ADR 0141,
 * ADR 0144).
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
    /** The most steps of a volume price. */
    public static final int MAX_TIERS = 10;
    /** The most products of a combo. */
    public static final int MAX_BUNDLE_ITEMS = 20;
    /** The largest group of a buy-X-pay-Y. */
    public static final int MAX_GROUP_QUANTITY = 1_000;

    private static final List<String> RULE_FIELDS = List.of("schemaVersion", "name", "active", "priority",
            "stackable", "validFrom", "validUntil", "target", "condition", "action");
    private static final List<String> VERSION_3_FIELDS = List.of("schemaVersion", "name", "active", "priority",
            "stackable", "validFrom", "validUntil", "target", "condition", "action", "couponOnly");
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
        Long readVersion = integer(definition.get("schemaVersion"));
        if (readVersion == null || readVersion < 1 || readVersion > PromotionRuleDefinition.SCHEMA_VERSION) {
            throw fail(PromotionErrorCode.UNSUPPORTED_VERSION, "this core knows versions 1, 2 and 3 of the promotion rules");
        }
        int version = readVersion.intValue();
        List<String> fields = version == 3 ? VERSION_3_FIELDS : RULE_FIELDS;
        if (!hasExactly(definition, fields)) {
            throw fail(PromotionErrorCode.INVALID_RULE,
                    "a definition of version " + version + " has exactly " + String.join(", ", fields));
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
        if (version == 1 && stackable.booleanValue()) {
            throw fail(PromotionErrorCode.STACKING_NOT_SUPPORTED, "version 1 applies one rule per line");
        }
        if (version == 3 && !definition.get("couponOnly").isBoolean()) {
            throw fail(PromotionErrorCode.INVALID_RULE, "couponOnly is true or false");
        }
        boolean couponOnly = version == 3 && definition.get("couponOnly").booleanValue();
        // Version 3 is version 2 plus couponOnly: the same targets, actions and checks (ADR 0153).
        int shape = version == 1 ? 1 : 2;
        LocalDate validFrom = day(definition.get("validFrom"));
        LocalDate validUntil = day(definition.get("validUntil"));
        if (validFrom != null && validUntil != null && validUntil.isBefore(validFrom)) {
            throw fail(PromotionErrorCode.INVALID_VALIDITY, "validUntil comes before validFrom");
        }
        Target target = target(definition.get("target"), shape);
        long minQuantityMilli = condition(definition.get("condition"));
        Action action = action(definition.get("action"), shape);
        PromotionRuleDefinition parsed = new PromotionRuleDefinition(version, name,
                definition.get("active").booleanValue(), priority.intValue(), stackable.booleanValue(), validFrom,
                validUntil, target, minQuantityMilli, action, couponOnly);
        if (shape == 2) {
            checkVersion2(parsed);
        }
        return parsed;
    }

    /**
     * The checks that look at more than one field of a version 2 rule, in this order: a group action counts its own
     * units, a combo names its products in its target too, and a new price never stacks.
     */
    private static void checkVersion2(PromotionRuleDefinition definition) {
        if (definition.isGroup() && definition.minQuantityMilli() != 0) {
            throw fail(PromotionErrorCode.INVALID_CONDITION, "a group action counts its own units, so its minQuantityMilli is 0");
        }
        if (definition.action() instanceof BundlePrice bundle) {
            Set<String> items = new HashSet<>();
            bundle.items().forEach(item -> items.add(item.productId()));
            boolean same = definition.target() instanceof Products products
                    && products.productIds().size() == items.size() && items.containsAll(products.productIds());
            if (!same) {
                throw fail(PromotionErrorCode.INVALID_TARGET, "a combo targets exactly the products of its items");
            }
        }
        if (definition.stackable() && !PromotionRuleDefinition.STACKABLE_ACTIONS.contains(definition.action().getClass())) {
            throw fail(PromotionErrorCode.STACKING_NOT_SUPPORTED, "an action that sets what a line costs never stacks");
        }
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

    private static Target target(JsonNode node, int version) {
        Predicate<JsonNode> isCode = item -> cleanText(item, MAX_CODE_LENGTH) != null;
        String kind = node.isObject() && node.has("kind") && node.get("kind").isString() ? node.get("kind").asString() : "";
        if (version == 2 && kind.equals("all") && hasExactly(node, List.of("kind"))) {
            return new All();
        }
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

    private static final List<String> VERSION_1_ACTIONS = List.of("percent_off", "amount_off", "price_override");
    private static final List<String> VERSION_2_ACTIONS = List.of("percent_off", "amount_off", "price_override",
            "volume_price", "buy_x_pay_y", "bundle_price", "order_percent_off", "order_amount_off");

    private static Action action(JsonNode node, int version) {
        String type = node.isObject() && node.has("type") && node.get("type").isString() ? node.get("type").asString() : "";
        List<String> known = version == 1 ? VERSION_1_ACTIONS : VERSION_2_ACTIONS;
        if (!known.contains(type)) {
            throw fail(PromotionErrorCode.UNKNOWN_ACTION, "version " + version + " knows " + String.join(", ", known));
        }
        return switch (type) {
            case "percent_off" -> new PercentOff((int) values(node, Map.of("percentBp", range(1, 10_000)))[0]);
            case "amount_off" -> new AmountOff(values(node, Map.of("amountPerUnitE4", range(1, MAX_RULE_VALUE)))[0]);
            case "price_override" -> new PriceOverride(values(node, Map.of("unitPriceE4", range(0, MAX_RULE_VALUE)))[0]);
            case "volume_price" -> volumePrice(node);
            case "buy_x_pay_y" -> buyXPayY(node);
            case "bundle_price" -> bundlePrice(node);
            case "order_percent_off" -> {
                long[] read = values(node, ordered("percentBp", range(1, 10_000), "minOrderCents", range(0, MAX_RULE_VALUE)));
                yield new OrderPercentOff((int) read[0], read[1]);
            }
            default -> {
                long[] read = values(node, ordered("amountCents", range(1, MAX_RULE_VALUE), "minOrderCents", range(0, MAX_RULE_VALUE)));
                yield new OrderAmountOff(read[0], read[1]);
            }
        };
    }

    private static long[] range(long min, long max) {
        return new long[] {min, max};
    }

    private static Map<String, long[]> ordered(String first, long[] firstRange, String second, long[] secondRange) {
        Map<String, long[]> fields = new LinkedHashMap<>();
        fields.put(first, firstRange);
        fields.put(second, secondRange);
        return fields;
    }

    /** Reads the fields of an action, which must be exactly these, each a whole number within its range. */
    private static long[] values(JsonNode node, Map<String, long[]> ranges) {
        List<String> fields = new ArrayList<>(List.of("type"));
        fields.addAll(ranges.keySet());
        if (!hasExactly(node, fields)) {
            throw invalidValue(node);
        }
        long[] read = new long[ranges.size()];
        int index = 0;
        for (Map.Entry<String, long[]> field : ranges.entrySet()) {
            Long value = integerBetween(node.get(field.getKey()), field.getValue()[0], field.getValue()[1]);
            if (value == null) {
                throw invalidValue(node);
            }
            read[index++] = value;
        }
        return read;
    }

    private static PromotionException invalidValue(JsonNode node) {
        return fail(PromotionErrorCode.INVALID_ACTION_VALUE, node.get("type").asString()
                + " has a field it does not know, lacks one, or one is out of range");
    }

    private static List<JsonNode> objects(JsonNode node, JsonNode list, int minItems, int maxItems) {
        if (list == null || !list.isArray() || list.size() < minItems || list.size() > maxItems) {
            throw invalidValue(node);
        }
        List<JsonNode> items = new ArrayList<>(list.size());
        for (JsonNode item : list.values()) {
            if (!item.isObject()) {
                throw invalidValue(node);
            }
            items.add(item);
        }
        return items;
    }

    private static Action volumePrice(JsonNode node) {
        if (!hasExactly(node, List.of("type", "tiers"))) {
            throw invalidValue(node);
        }
        List<VolumeTier> tiers = new ArrayList<>();
        for (JsonNode tier : objects(node, node.get("tiers"), 1, MAX_TIERS)) {
            Long minimum = hasExactly(tier, List.of("minQuantityMilli", "unitPriceE4"))
                    ? integerBetween(tier.get("minQuantityMilli"), 1, MAX_RULE_VALUE) : null;
            Long price = minimum == null ? null : integerBetween(tier.get("unitPriceE4"), 0, MAX_RULE_VALUE);
            if (price == null) {
                throw invalidValue(node);
            }
            tiers.add(new VolumeTier(minimum, price));
        }
        // Each step asks for more and charges less, so the step a quantity reaches is never ambiguous.
        for (int index = 1; index < tiers.size(); index++) {
            if (tiers.get(index).minQuantityMilli() <= tiers.get(index - 1).minQuantityMilli()
                    || tiers.get(index).unitPriceE4() >= tiers.get(index - 1).unitPriceE4()) {
                throw invalidValue(node);
            }
        }
        return new VolumePrice(tiers);
    }

    private static Action buyXPayY(JsonNode node) {
        long[] read = values(node, ordered("buyQuantity", range(2, MAX_GROUP_QUANTITY), "payQuantity",
                range(1, MAX_GROUP_QUANTITY - 1)));
        if (read[1] >= read[0]) {
            throw invalidValue(node);
        }
        return new BuyXPayY((int) read[0], (int) read[1]);
    }

    private static Action bundlePrice(JsonNode node) {
        Long price = hasExactly(node, List.of("type", "items", "bundlePriceCents"))
                ? integerBetween(node.get("bundlePriceCents"), 0, MAX_RULE_VALUE) : null;
        if (price == null) {
            throw invalidValue(node);
        }
        List<BundleItem> items = new ArrayList<>();
        Set<String> seen = new HashSet<>();
        for (JsonNode item : objects(node, node.get("items"), 2, MAX_BUNDLE_ITEMS)) {
            JsonNode product = item.get("productId");
            Long quantity = hasExactly(item, List.of("productId", "quantityMilli"))
                    ? integerBetween(item.get("quantityMilli"), 1, MAX_RULE_VALUE) : null;
            if (quantity == null || !product.isString() || !UUID_V7.matcher(product.asString()).matches()) {
                throw invalidValue(node);
            }
            items.add(new BundleItem(product.asString(), quantity));
            seen.add(product.asString());
        }
        if (seen.size() != items.size()) {
            throw invalidValue(node);
        }
        return new BundlePrice(items, price);
    }

    static boolean hasExactly(JsonNode node, List<String> fields) {
        return node.size() == fields.size() && fields.stream().allMatch(node::has);
    }

    /**
     * Reads a whole number the way JavaScript does: {@code 10.0} is 10, {@code 1.5} is not a whole number.
     */
    static Long integer(JsonNode node) {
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

    static Long integerBetween(JsonNode node, long min, long max) {
        Long value = integer(node);
        return value != null && value >= min && value <= max ? value : null;
    }

    /**
     * Reads a clean text: 1 to {@code maxLength} UTF-16 units, no control characters, no space at either end.
     */
    static String cleanText(JsonNode node, int maxLength) {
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
