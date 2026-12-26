package io.github.mauriciotorrez1.pos.core.catalog;

import io.github.mauriciotorrez1.pos.core.catalog.ProductComposition.Ingredient;
import io.github.mauriciotorrez1.pos.core.catalog.ProductComposition.ModifierGroup;
import io.github.mauriciotorrez1.pos.core.catalog.ProductComposition.ModifierOption;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.stream.Collectors;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Repository;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ArrayNode;
import tools.jackson.databind.node.ObjectNode;

/**
 * Reads and replaces the recipe and the modifiers of a product (F4-13, F4-14, ADR 0150). They are configuration, not
 * a ledger: a save replaces them whole, and a past sale keeps its own copy of what it took.
 */
@Repository
class CompositionStore {

    private final JdbcTemplate jdbc;
    private final JsonMapper json;

    CompositionStore(JdbcTemplate jdbc, JsonMapper json) {
        this.jdbc = jdbc;
        this.json = json;
    }

    /**
     * Reads what a product is made of.
     *
     * @param productId the product, which must exist
     * @return its composition, with the name and unit of each ingredient
     */
    ProductComposition read(UUID productId) {
        Boolean sellable = jdbc.queryForObject("SELECT sellable FROM product WHERE id = ?", Boolean.class, productId);
        List<Ingredient> recipe = jdbc.query("""
                SELECT r.ingredient_id, i.name, i.unit, r.quantity_milli FROM product_recipe_item r
                JOIN product i ON i.tenant_id = r.tenant_id AND i.id = r.ingredient_id
                WHERE r.product_id = ? ORDER BY r.position
                """, (rs, n) -> new Ingredient(rs.getObject(1, UUID.class), rs.getString(2), rs.getString(3), rs.getLong(4)), productId);
        Map<UUID, List<Ingredient>> optionIngredients = new LinkedHashMap<>();
        jdbc.query("""
                SELECT oi.option_id, oi.ingredient_id, i.name, i.unit, oi.quantity_milli FROM product_modifier_option_ingredient oi
                JOIN product_modifier_option o ON o.tenant_id = oi.tenant_id AND o.id = oi.option_id
                JOIN product_modifier_group g ON g.tenant_id = o.tenant_id AND g.id = o.group_id
                JOIN product i ON i.tenant_id = oi.tenant_id AND i.id = oi.ingredient_id
                WHERE g.product_id = ? ORDER BY oi.option_id, oi.position
                """, rs -> {
            optionIngredients.computeIfAbsent(rs.getObject(1, UUID.class), key -> new ArrayList<>())
                    .add(new Ingredient(rs.getObject(2, UUID.class), rs.getString(3), rs.getString(4), rs.getLong(5)));
        }, productId);
        Map<UUID, List<ModifierOption>> options = new LinkedHashMap<>();
        jdbc.query("""
                SELECT o.group_id, o.id, o.name, o.price_cents FROM product_modifier_option o
                JOIN product_modifier_group g ON g.tenant_id = o.tenant_id AND g.id = o.group_id
                WHERE g.product_id = ? ORDER BY o.group_id, o.position
                """, rs -> {
            UUID optionId = rs.getObject(2, UUID.class);
            options.computeIfAbsent(rs.getObject(1, UUID.class), key -> new ArrayList<>())
                    .add(new ModifierOption(optionId, rs.getString(3), rs.getLong(4), optionIngredients.getOrDefault(optionId, List.of())));
        }, productId);
        List<ModifierGroup> groups = jdbc.query("""
                SELECT id, name, min_selections, max_selections FROM product_modifier_group WHERE product_id = ? ORDER BY position
                """, (rs, n) -> {
            UUID groupId = rs.getObject(1, UUID.class);
            return new ModifierGroup(groupId, rs.getString(2), rs.getInt(3), rs.getInt(4), options.getOrDefault(groupId, List.of()));
        }, productId);
        return new ProductComposition(productId, Boolean.TRUE.equals(sellable), recipe, groups);
    }

    /**
     * Replaces the composition of a product with the one given, already checked.
     *
     * @param composition what the product is made of now
     */
    void replace(ProductComposition composition) {
        UUID productId = composition.productId();
        jdbc.update("UPDATE product SET sellable = ?, updated_at = now() WHERE id = ?", composition.sellable(), productId);
        jdbc.update("DELETE FROM product_recipe_item WHERE product_id = ?", productId);
        // The options and their ingredients go with their group (ON DELETE CASCADE).
        jdbc.update("DELETE FROM product_modifier_group WHERE product_id = ?", productId);
        int position = 0;
        for (Ingredient item : composition.recipe()) {
            position++;
            jdbc.update("INSERT INTO product_recipe_item (product_id, ingredient_id, position, quantity_milli) VALUES (?, ?, ?, ?)",
                    productId, item.ingredientId(), position, item.quantityMilli());
        }
        int groupPosition = 0;
        for (ModifierGroup group : composition.modifierGroups()) {
            groupPosition++;
            jdbc.update("""
                    INSERT INTO product_modifier_group (id, product_id, position, name, min_selections, max_selections)
                    VALUES (?, ?, ?, ?, ?, ?)
                    """, group.id(), productId, groupPosition, group.name(), group.minSelections(), group.maxSelections());
            int optionPosition = 0;
            for (ModifierOption option : group.options()) {
                optionPosition++;
                jdbc.update("INSERT INTO product_modifier_option (id, group_id, position, name, price_cents) VALUES (?, ?, ?, ?, ?)",
                        option.id(), group.id(), optionPosition, option.name(), option.priceCents());
                int ingredientPosition = 0;
                for (Ingredient item : option.ingredients()) {
                    ingredientPosition++;
                    jdbc.update("""
                            INSERT INTO product_modifier_option_ingredient (option_id, ingredient_id, position, quantity_milli)
                            VALUES (?, ?, ?, ?)
                            """, option.id(), item.ingredientId(), ingredientPosition, item.quantityMilli());
                }
            }
        }
    }

    /**
     * Writes the composition as the change feed carries it in the product (ADR 0150): always the three fields, so a
     * register knows a recipe or a group was removed too.
     *
     * @param productId the product
     * @return {@code sellable}, {@code recipe} and {@code modifierGroups}
     */
    ObjectNode feedFields(UUID productId) {
        ProductComposition composition = read(productId);
        ObjectNode fields = json.createObjectNode();
        fields.put("sellable", composition.sellable());
        writeIngredients(fields.putArray("recipe"), composition.recipe());
        ArrayNode groups = fields.putArray("modifierGroups");
        for (ModifierGroup group : composition.modifierGroups()) {
            ObjectNode node = groups.addObject();
            node.put("id", group.id().toString());
            node.put("name", group.name());
            node.put("minSelections", group.minSelections());
            node.put("maxSelections", group.maxSelections());
            ArrayNode options = node.putArray("options");
            for (ModifierOption option : group.options()) {
                ObjectNode optionNode = options.addObject();
                optionNode.put("id", option.id().toString());
                optionNode.put("name", option.name());
                optionNode.put("priceCents", option.priceCents());
                writeIngredients(optionNode.putArray("ingredients"), option.ingredients());
            }
        }
        return fields;
    }

    private static void writeIngredients(ArrayNode target, List<Ingredient> ingredients) {
        for (Ingredient item : ingredients) {
            ObjectNode node = target.addObject();
            node.put("ingredientId", item.ingredientId().toString());
            node.put("unit", item.unit());
            node.put("quantityMilli", item.quantityMilli());
        }
    }

    /**
     * Tells whether a product is an ingredient of another one, in a recipe or in an option.
     *
     * @param productId the product
     * @return true when some other product takes it
     */
    boolean isIngredientOfAnother(UUID productId) {
        return Boolean.TRUE.equals(jdbc.queryForObject("""
                SELECT EXISTS (SELECT 1 FROM product_recipe_item WHERE ingredient_id = ? AND product_id <> ?)
                    OR EXISTS (SELECT 1 FROM product_modifier_option_ingredient oi
                               JOIN product_modifier_option o ON o.tenant_id = oi.tenant_id AND o.id = oi.option_id
                               JOIN product_modifier_group g ON g.tenant_id = o.tenant_id AND g.id = o.group_id
                               WHERE oi.ingredient_id = ? AND g.product_id <> ?)
                """, Boolean.class, productId, productId, productId, productId));
    }

    /**
     * Tells whether a product has a recipe or modifiers of its own.
     *
     * @param productId the product
     * @return true when it has either
     */
    boolean isComposed(UUID productId) {
        return Boolean.TRUE.equals(jdbc.queryForObject("""
                SELECT EXISTS (SELECT 1 FROM product_recipe_item WHERE product_id = ?)
                    OR EXISTS (SELECT 1 FROM product_modifier_group WHERE product_id = ?)
                """, Boolean.class, productId, productId));
    }

    /**
     * Tells whether a group or an option id belongs to another product, so a save never takes it over.
     *
     * @param productId the product being saved
     * @param ids       the ids of its groups and options
     * @return true when one of them is taken
     */
    boolean idsTakenByAnother(UUID productId, List<UUID> ids) {
        if (ids.isEmpty()) {
            return false;
        }
        // A literal of an array of UUIDs: ids are UUIDs, so nothing in it needs quoting.
        String array = ids.stream().map(UUID::toString).collect(Collectors.joining(",", "{", "}"));
        return Boolean.TRUE.equals(jdbc.queryForObject("""
                SELECT EXISTS (SELECT 1 FROM product_modifier_group WHERE id = ANY (CAST(? AS uuid[])) AND product_id <> ?)
                    OR EXISTS (SELECT 1 FROM product_modifier_option o
                               JOIN product_modifier_group g ON g.tenant_id = o.tenant_id AND g.id = o.group_id
                               WHERE o.id = ANY (CAST(? AS uuid[])) AND g.product_id <> ?)
                """, Boolean.class, array, productId, array, productId));
    }
}
