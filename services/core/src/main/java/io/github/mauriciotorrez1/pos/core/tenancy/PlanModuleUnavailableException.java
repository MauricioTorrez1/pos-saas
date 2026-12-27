package io.github.mauriciotorrez1.pos.core.tenancy;

/** The owner tried to turn on a module the plan of the business does not include (ADR 0160). */
public class PlanModuleUnavailableException extends RuntimeException {

    private final transient Plan plan;
    private final transient PlanModule module;

    /**
     * Creates the exception.
     *
     * @param plan   the plan of the business
     * @param module the module it does not include
     */
    public PlanModuleUnavailableException(Plan plan, PlanModule module) {
        super("The plan " + plan.code() + " does not include the module " + module.key());
        this.plan = plan;
        this.module = module;
    }

    /** @return the plan of the business */
    public Plan plan() {
        return plan;
    }

    /** @return the module it does not include */
    public PlanModule module() {
        return module;
    }
}
