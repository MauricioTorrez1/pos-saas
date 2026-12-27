package io.github.mauriciotorrez1.pos.core.tenancy;

/** An admin action would add one more of a resource than the plan of the business allows (ADR 0156). */
public class PlanLimitReachedException extends RuntimeException {

    private final transient Plan plan;
    private final transient LimitedResource resource;
    private final int limit;
    private final long used;

    /**
     * Creates the exception.
     *
     * @param plan     the plan of the business
     * @param resource what ran out
     * @param limit    how many the plan allows
     * @param used     how many the business has
     */
    public PlanLimitReachedException(Plan plan, LimitedResource resource, int limit, long used) {
        super("The plan " + plan.code() + " allows " + limit + " " + resource.key() + " and the business has " + used);
        this.plan = plan;
        this.resource = resource;
        this.limit = limit;
        this.used = used;
    }

    /** @return the plan of the business */
    public Plan plan() {
        return plan;
    }

    /** @return what ran out */
    public LimitedResource resource() {
        return resource;
    }

    /** @return how many the plan allows */
    public int limit() {
        return limit;
    }

    /** @return how many the business has */
    public long used() {
        return used;
    }
}
