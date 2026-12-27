package io.github.mauriciotorrez1.pos.core.tenancy;

import java.util.Collections;
import java.util.EnumSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * What a business of each type starts with (F4-02, ADR 0156): its units, suggested categories, tax, modules, minimum
 * margin, keyboard shortcuts and the closing line of its ticket. The owner changes any of them later.
 *
 * @param modules          the modules it uses, before the plan narrows them
 * @param units            the base units its products are sold in
 * @param categories       the categories suggested for its catalog
 * @param taxRateBp        the VAT rate of a new product, in basis points
 * @param pricesIncludeTax whether the prices it types already include VAT
 * @param minMarginBp      the minimum margin the owner is warned under (ADR 0136), in basis points
 * @param shortcuts        suggested keys of the register, by action
 * @param ticketFarewell   the last line of its ticket
 */
public record BusinessDefaults(Set<PlanModule> modules, List<String> units, List<String> categories, int taxRateBp,
                               boolean pricesIncludeTax, int minMarginBp, Map<String, String> shortcuts,
                               String ticketFarewell) {

    private static final int STANDARD_VAT_BP = 1600;

    /**
     * The defaults of a type.
     *
     * @param type the type of business
     * @return its defaults
     */
    public static BusinessDefaults of(BusinessType type) {
        return switch (type) {
            case HARDWARE -> new BusinessDefaults(
                    EnumSet.of(PlanModule.PURCHASING, PlanModule.INVOICING, PlanModule.PROMOTIONS, PlanModule.REPAIRS),
                    List.of("piece", "meter", "kilogram", "liter"),
                    List.of("Herramientas", "Plomería", "Electricidad", "Pinturas", "Tornillería", "Construcción",
                            "Jardinería", "Cerrajería"),
                    STANDARD_VAT_BP, true, 1_500,
                    withShortcut("price_check", "F5"),
                    "Gracias por su compra. Conserve su ticket para cambios.");
            // Ice cream is not one of the foods taxed at 0% (LIVA art. 2-A); the accountant confirms it.
            case ICE_CREAM -> new BusinessDefaults(
                    EnumSet.of(PlanModule.RECIPES, PlanModule.PROMOTIONS, PlanModule.INVOICING),
                    List.of("piece", "kilogram", "liter"),
                    List.of("Helados", "Paletas", "Aguas frescas", "Malteadas", "Toppings", "Conos y vasos", "Para llevar"),
                    STANDARD_VAT_BP, true, 3_000,
                    withShortcut("modifiers", "F6"),
                    "¡Gracias por tu visita! Vuelve pronto.");
            case OTHER -> new BusinessDefaults(
                    EnumSet.of(PlanModule.INVOICING, PlanModule.PROMOTIONS),
                    List.of("piece"),
                    List.of("General"),
                    STANDARD_VAT_BP, true, 1_500,
                    withShortcut("price_check", "F5"),
                    "Gracias por su compra.");
        };
    }

    /** The keys every register shares, plus the one the type needs most. */
    private static Map<String, String> withShortcut(String action, String key) {
        Map<String, String> keys = new LinkedHashMap<>();
        keys.put("charge", "F12");
        keys.put("search", "F3");
        keys.put("quantity", "F4");
        keys.put(action, key);
        keys.put("cash_in", "F7");
        keys.put("cash_out", "F8");
        return Collections.unmodifiableMap(keys);
    }
}
