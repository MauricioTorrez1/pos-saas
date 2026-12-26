package io.github.mauriciotorrez1.pos.core.catalog;

import java.util.List;
import java.util.UUID;

/**
 * What a product is made of and what the customer chooses with it (F4-13, F4-14, ADR 0150): whether it is rung up at
 * all, its recipe per unit sold, and its groups of modifiers. A product of the hardware store has none of it: it is
 * sellable, with an empty recipe and no groups.
 *
 * @param productId      the product
 * @param sellable       false for an ingredient that is bought and counted but never rung up
 * @param recipe         what one unit sold takes out of each ingredient, in order
 * @param modifierGroups the groups of options, in the order the cashier sees them
 */
public record ProductComposition(UUID productId, boolean sellable, List<Ingredient> recipe, List<ModifierGroup> modifierGroups) {

    /** The most groups a product has, and options a group has. */
    public static final int MAX_GROUPS = 10;
    public static final int MAX_OPTIONS = 30;
    /** The most ingredients a recipe or an option takes. */
    public static final int MAX_INGREDIENTS = 30;
    /** The longest name of a group or an option. */
    public static final int MAX_NAME_LENGTH = 60;
    /** The highest price of an option, in cents: one million pesos. */
    public static final long MAX_PRICE_CENTS = 100_000_000L;
    /** The most one unit takes of an ingredient, in thousandths: a thousand units. */
    public static final long MAX_QUANTITY_MILLI = 1_000_000L;

    public ProductComposition {
        recipe = List.copyOf(recipe);
        modifierGroups = List.copyOf(modifierGroups);
    }

    /**
     * Whether the product has a recipe or modifiers, which only a product sold by the piece may have.
     *
     * @return true when the recipe or the groups are not empty
     */
    public boolean isComposed() {
        return !recipe.isEmpty() || !modifierGroups.isEmpty();
    }

    /**
     * One ingredient of a recipe or of an option.
     *
     * @param ingredientId  the product used as ingredient
     * @param name          its name, for the panel; empty in a request
     * @param unit          its unit ({@code piece}, {@code meter}, {@code kilogram} or {@code liter}); empty in a request
     * @param quantityMilli how much one unit takes, in thousandths of the unit of the ingredient
     */
    public record Ingredient(UUID ingredientId, String name, String unit, long quantityMilli) {
    }

    /**
     * A group of options.
     *
     * @param id            a UUIDv7 the panel chose, kept between saves
     * @param name          what the cashier reads, such as «Toppings»
     * @param minSelections how many options the customer must choose at least
     * @param maxSelections how many options the customer may choose at most
     * @param options       the options, in order
     */
    public record ModifierGroup(UUID id, String name, int minSelections, int maxSelections, List<ModifierOption> options) {
        public ModifierGroup {
            options = List.copyOf(options);
        }
    }

    /**
     * One option of a group.
     *
     * @param id          a UUIDv7 the panel chose, kept between saves
     * @param name        what the ticket prints, such as «Nutella»
     * @param priceCents  what it adds to one unit of the product, VAT included; 0 for a free option
     * @param ingredients what it takes out of each ingredient per unit
     */
    public record ModifierOption(UUID id, String name, long priceCents, List<Ingredient> ingredients) {
        public ModifierOption {
            ingredients = List.copyOf(ingredients);
        }
    }
}
