package io.github.mauriciotorrez1.pos.core.catalog.web;

import io.github.mauriciotorrez1.pos.core.catalog.InvalidProductException;
import io.github.mauriciotorrez1.pos.core.catalog.ProductComposition;
import io.github.mauriciotorrez1.pos.core.catalog.ProductComposition.Ingredient;
import io.github.mauriciotorrez1.pos.core.catalog.ProductComposition.ModifierGroup;
import io.github.mauriciotorrez1.pos.core.catalog.ProductComposition.ModifierOption;
import io.github.mauriciotorrez1.pos.core.catalog.ProductCompositions;
import io.github.mauriciotorrez1.pos.core.identity.UserDirectory;
import java.util.List;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;

/**
 * The recipe and the modifiers of a product (F4-13, F4-14, ADR 0150). Everyone who reads products reads them; only
 * who changes prices saves them, because the options carry prices.
 */
@RestController
@RequestMapping("/products/{id}/composition")
class CompositionController {

    private final ProductCompositions compositions;
    private final UserDirectory directory;

    CompositionController(ProductCompositions compositions, UserDirectory directory) {
        this.compositions = compositions;
        this.directory = directory;
    }

    /**
     * Reads what a product is made of.
     *
     * @param id the product
     * @return its composition, with the name and unit of each ingredient
     */
    @GetMapping
    CompositionView get(@PathVariable UUID id) {
        return CompositionView.of(compositions.get(id));
    }

    /**
     * Replaces what a product is made of. Repeating the same body changes nothing but the audit log.
     *
     * @param id      the product
     * @param request the whole composition: lists sent empty remove the recipe or the groups
     * @param jwt     the token of the caller
     * @return the composition as stored
     */
    @PutMapping
    CompositionView put(@PathVariable UUID id, @RequestBody CompositionRequest request, @AuthenticationPrincipal Jwt jwt) {
        if (request == null || request.sellable() == null || request.recipe() == null || request.modifierGroups() == null) {
            throw new InvalidProductException("send sellable, recipe and modifierGroups");
        }
        ProductComposition proposed = new ProductComposition(id, request.sellable(), ingredients(request.recipe()),
                request.modifierGroups().stream().map(CompositionController::group).toList());
        UUID actor = directory.findActiveBySubject(jwt.getSubject())
                .orElseThrow(() -> new ResponseStatusException(HttpStatus.FORBIDDEN)).id();
        return CompositionView.of(compositions.set(actor, proposed));
    }

    private static ModifierGroup group(GroupRequest group) {
        if (group == null || group.options() == null) {
            throw new InvalidProductException("each group needs its options");
        }
        return new ModifierGroup(group.id(), group.name(), group.minSelections(), group.maxSelections(),
                group.options().stream().map(option -> {
                    if (option == null) {
                        throw new InvalidProductException("an option is empty");
                    }
                    return new ModifierOption(option.id(), option.name(), option.priceCents(),
                            ingredients(option.ingredients() == null ? List.of() : option.ingredients()));
                }).toList());
    }

    private static List<Ingredient> ingredients(List<IngredientRequest> items) {
        return items.stream().map(item -> {
            if (item == null) {
                throw new InvalidProductException("an ingredient is empty");
            }
            return new Ingredient(item.ingredientId(), null, null, item.quantityMilli());
        }).toList();
    }

    /** What the panel sends. */
    record CompositionRequest(Boolean sellable, List<IngredientRequest> recipe, List<GroupRequest> modifierGroups) {
    }

    record IngredientRequest(UUID ingredientId, long quantityMilli) {
    }

    record GroupRequest(UUID id, String name, int minSelections, int maxSelections, List<OptionRequest> options) {
    }

    record OptionRequest(UUID id, String name, long priceCents, List<IngredientRequest> ingredients) {
    }

    /** What the panel reads: the same shape, with the name and unit of each ingredient. */
    record CompositionView(UUID productId, boolean sellable, List<IngredientView> recipe, List<GroupView> modifierGroups) {
        static CompositionView of(ProductComposition composition) {
            return new CompositionView(composition.productId(), composition.sellable(), IngredientView.of(composition.recipe()),
                    composition.modifierGroups().stream().map(group -> new GroupView(group.id(), group.name(), group.minSelections(),
                            group.maxSelections(), group.options().stream().map(option -> new OptionView(option.id(), option.name(),
                            option.priceCents(), IngredientView.of(option.ingredients()))).toList())).toList());
        }
    }

    record IngredientView(UUID ingredientId, String name, String unit, long quantityMilli) {
        static List<IngredientView> of(List<Ingredient> items) {
            return items.stream().map(item -> new IngredientView(item.ingredientId(), item.name(), item.unit(), item.quantityMilli())).toList();
        }
    }

    record GroupView(UUID id, String name, int minSelections, int maxSelections, List<OptionView> options) {
    }

    record OptionView(UUID id, String name, long priceCents, List<IngredientView> ingredients) {
    }
}
