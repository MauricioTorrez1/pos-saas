package io.github.mauriciotorrez1.pos.core.tenancy;

import java.util.Arrays;
import java.util.EnumMap;
import java.util.EnumSet;
import java.util.Map;
import java.util.Optional;
import java.util.OptionalInt;
import java.util.Set;

/**
 * The plans a business can be on, with what each one counts and which modules it turns on (ADR 0156). They live in the
 * code so the limits are covered by the tests; F4-04 adds their prices.
 */
public enum Plan {

    /** The plan of every new business. */
    FREE("free", "Gratis", limits(1, 1, 3, 1_000),
            EnumSet.of(PlanModule.RECIPES, PlanModule.TRACEABILITY, PlanModule.PURCHASING)),
    /** One branch with a few registers. */
    BASIC("basic", "Básico", limits(1, 3, 10, 10_000),
            EnumSet.of(PlanModule.RECIPES, PlanModule.TRACEABILITY, PlanModule.PURCHASING, PlanModule.INVOICING,
                    PlanModule.PROMOTIONS, PlanModule.REPAIRS, PlanModule.DINING, PlanModule.PHARMACY)),
    /** Several branches and the accounting module. */
    PRO("pro", "Pro", limits(5, 15, 50, null), EnumSet.allOf(PlanModule.class)),
    /** No limits: the family businesses and every business the operator set up by hand. */
    INTERNAL("internal", "Interno", limits(null, null, null, null), EnumSet.allOf(PlanModule.class));

    private final String code;
    private final String displayName;
    private final Map<LimitedResource, Integer> limits;
    private final Set<PlanModule> modules;

    Plan(String code, String displayName, Map<LimitedResource, Integer> limits, Set<PlanModule> modules) {
        this.code = code;
        this.displayName = displayName;
        this.limits = limits;
        this.modules = modules;
    }

    private static Map<LimitedResource, Integer> limits(Integer branches, Integer registers, Integer users, Integer products) {
        Map<LimitedResource, Integer> limits = new EnumMap<>(LimitedResource.class);
        limits.put(LimitedResource.BRANCHES, branches);
        limits.put(LimitedResource.REGISTERS, registers);
        limits.put(LimitedResource.USERS, users);
        limits.put(LimitedResource.PRODUCTS, products);
        return limits;
    }

    /**
     * The code stored in {@code tenant_plan.plan}.
     *
     * @return the code, such as {@code free}
     */
    public String code() {
        return code;
    }

    /**
     * The name the panel shows.
     *
     * @return the name in Spanish, such as {@code Gratis}
     */
    public String displayName() {
        return displayName;
    }

    /**
     * How many of a resource the plan allows.
     *
     * @param resource what is counted
     * @return the limit, or empty when there is none
     */
    public OptionalInt limitOf(LimitedResource resource) {
        Integer limit = limits.get(resource);
        return limit == null ? OptionalInt.empty() : OptionalInt.of(limit);
    }

    /**
     * The modules the plan turns on.
     *
     * @return an unmodifiable set
     */
    public Set<PlanModule> modules() {
        return Set.copyOf(modules);
    }

    /**
     * Finds the plan of a code.
     *
     * @param code the stored code
     * @return the plan, or empty for an unknown code
     */
    public static Optional<Plan> fromCode(String code) {
        return Arrays.stream(values()).filter(plan -> plan.code.equals(code)).findFirst();
    }
}
