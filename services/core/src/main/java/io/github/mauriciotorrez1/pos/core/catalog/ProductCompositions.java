package io.github.mauriciotorrez1.pos.core.catalog;

import io.github.mauriciotorrez1.pos.core.catalog.ProductComposition.Ingredient;
import io.github.mauriciotorrez1.pos.core.catalog.ProductComposition.ModifierGroup;
import io.github.mauriciotorrez1.pos.core.catalog.ProductComposition.ModifierOption;
import io.github.mauriciotorrez1.pos.core.reporting.AuditEntry;
import io.github.mauriciotorrez1.pos.core.reporting.AuditLog;
import io.github.mauriciotorrez1.pos.money.Unit;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ObjectNode;

/**
 * The recipe, the ingredients and the modifiers of the products of the current business (F4-13, F4-14, ADR 0152). The
 * owner sets them in the panel; each save replaces them whole, is audited and republishes the product to the registers
 * in the same transaction, so a register sells with them even without internet.
 */
@Service
public class ProductCompositions {

    private static final long MILLI_PER_UNIT = 1000;
    private static final int UUID_VERSION_7 = 7;

    private final ProductCatalog catalog;
    private final CompositionStore store;
    private final AuditLog auditLog;
    private final JsonMapper json;

    ProductCompositions(ProductCatalog catalog, CompositionStore store, AuditLog auditLog, JsonMapper json) {
        this.catalog = catalog;
        this.store = store;
        this.auditLog = auditLog;
        this.json = json;
    }

    /**
     * Reads what a product is made of.
     *
     * @param productId the product
     * @return its composition; a product of the hardware store is sellable with nothing else
     * @throws ProductNotFoundException if it does not exist or was deleted
     */
    @Transactional(readOnly = true)
    public ProductComposition get(UUID productId) {
        catalog.get(productId);
        return store.read(productId);
    }

    /**
     * Replaces what a product is made of. Ingredients come with their id and quantity; their name and unit are the
     * catalog's.
     *
     * @param actorId  who saves it, for the audit entry
     * @param proposed the new composition
     * @return the composition as stored
     * @throws ProductNotFoundException if the product or an ingredient does not exist or was deleted
     * @throws InvalidProductException  if the composition breaks a rule of ADR 0152
     */
    @Transactional
    public ProductComposition set(UUID actorId, ProductComposition proposed) {
        UUID productId = proposed.productId();
        Product product = catalog.lockForComposition(productId);
        ProductComposition clean = check(product, proposed);
        ProductComposition before = store.read(productId);
        store.replace(clean);
        ProductComposition after = store.read(productId);
        auditLog.record(new AuditEntry(actorId, "product.composition_set", "product", productId, summary(before), summary(after)));
        catalog.republish(productId);
        return after;
    }

    private ProductComposition check(Product product, ProductComposition proposed) {
        UUID productId = product.id();
        if (proposed.isComposed()) {
            if (product.unit() != Unit.PIECE) {
                throw new InvalidProductException("only a product sold by the piece has a recipe or modifiers");
            }
            if (!proposed.sellable()) {
                throw new InvalidProductException("a product that is not sold has no recipe or modifiers");
            }
            if (store.isIngredientOfAnother(productId)) {
                throw new InvalidProductException("an ingredient of another product cannot have a recipe or modifiers of its own");
            }
        }
        List<Ingredient> recipe = ingredients(productId, proposed.recipe(), "the recipe");
        if (proposed.modifierGroups().size() > ProductComposition.MAX_GROUPS) {
            throw new InvalidProductException("a product has at most " + ProductComposition.MAX_GROUPS + " groups of modifiers");
        }
        Set<UUID> ids = new HashSet<>();
        List<ModifierGroup> groups = new ArrayList<>();
        for (ModifierGroup group : proposed.modifierGroups()) {
            groups.add(group(productId, group, ids));
        }
        if (store.idsTakenByAnother(productId, List.copyOf(ids))) {
            throw new InvalidProductException("a group or an option belongs to another product");
        }
        return new ProductComposition(productId, proposed.sellable(), recipe, groups);
    }

    private ModifierGroup group(UUID productId, ModifierGroup group, Set<UUID> ids) {
        requireNewId(group.id(), ids);
        String name = name(group.name(), "a group");
        int options = group.options().size();
        if (options < 1 || options > ProductComposition.MAX_OPTIONS) {
            throw new InvalidProductException("the group " + name + " has from 1 to " + ProductComposition.MAX_OPTIONS + " options");
        }
        if (group.minSelections() < 0 || group.maxSelections() < 1 || group.minSelections() > group.maxSelections()
                || group.maxSelections() > options) {
            throw new InvalidProductException("the group " + name + " asks for a number of options it cannot have");
        }
        List<ModifierOption> clean = new ArrayList<>();
        for (ModifierOption option : group.options()) {
            requireNewId(option.id(), ids);
            String optionName = name(option.name(), "an option");
            if (option.priceCents() < 0 || option.priceCents() > ProductComposition.MAX_PRICE_CENTS) {
                throw new InvalidProductException("the option " + optionName + " has a price out of range");
            }
            clean.add(new ModifierOption(option.id(), optionName, option.priceCents(),
                    ingredients(productId, option.ingredients(), "the option " + optionName)));
        }
        return new ModifierGroup(group.id(), name, group.minSelections(), group.maxSelections(), clean);
    }

    /** Checks the ingredients of a recipe or an option and takes their name and unit from the catalog. */
    private List<Ingredient> ingredients(UUID productId, List<Ingredient> proposed, String where) {
        if (proposed.size() > ProductComposition.MAX_INGREDIENTS) {
            throw new InvalidProductException(where + " takes at most " + ProductComposition.MAX_INGREDIENTS + " ingredients");
        }
        Set<UUID> seen = new HashSet<>();
        List<Ingredient> clean = new ArrayList<>();
        for (Ingredient item : proposed) {
            UUID ingredientId = item.ingredientId();
            if (ingredientId == null || ingredientId.equals(productId)) {
                throw new InvalidProductException(where + " cannot take the product itself");
            }
            if (!seen.add(ingredientId)) {
                throw new InvalidProductException(where + " names the same ingredient twice");
            }
            Product ingredient = catalog.get(ingredientId);
            if (store.isComposed(ingredientId)) {
                throw new InvalidProductException(ingredient.name() + " has a recipe or modifiers of its own and cannot be an ingredient");
            }
            long quantity = item.quantityMilli();
            if (quantity < 1 || quantity > ProductComposition.MAX_QUANTITY_MILLI) {
                throw new InvalidProductException(where + " takes an amount of " + ingredient.name() + " out of range");
            }
            if (ingredient.unit() == Unit.PIECE && quantity % MILLI_PER_UNIT != 0) {
                throw new InvalidProductException(ingredient.name() + " is counted by the piece: use whole pieces");
            }
            clean.add(new Ingredient(ingredientId, ingredient.name(), ingredient.unit().code(), quantity));
        }
        return clean;
    }

    private static String name(String name, String what) {
        String trimmed = name == null ? "" : name.strip();
        if (trimmed.isEmpty() || trimmed.length() > ProductComposition.MAX_NAME_LENGTH) {
            throw new InvalidProductException(what + " needs a name of 1 to " + ProductComposition.MAX_NAME_LENGTH + " characters");
        }
        return trimmed;
    }

    private static void requireNewId(UUID id, Set<UUID> ids) {
        if (id == null || id.version() != UUID_VERSION_7) {
            throw new InvalidProductException("each group and option needs the UUIDv7 the panel gave it");
        }
        if (!ids.add(id)) {
            throw new InvalidProductException("two groups or options share an id");
        }
    }

    /** What the audit log keeps of a composition: the recipe by ingredient, and how many groups and options it has. */
    private String summary(ProductComposition composition) {
        ObjectNode summary = json.createObjectNode();
        summary.put("sellable", composition.sellable());
        var recipe = summary.putArray("recipe");
        composition.recipe().forEach(item -> recipe.addObject()
                .put("ingredientId", item.ingredientId().toString()).put("quantityMilli", item.quantityMilli()));
        summary.put("modifierGroups", composition.modifierGroups().size());
        summary.put("options", composition.modifierGroups().stream().mapToInt(group -> group.options().size()).sum());
        return summary.toString();
    }
}
