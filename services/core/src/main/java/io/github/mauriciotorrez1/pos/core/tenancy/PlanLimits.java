package io.github.mauriciotorrez1.pos.core.tenancy;

import java.sql.Timestamp;
import java.time.Clock;
import java.util.EnumMap;
import java.util.List;
import java.util.Map;
import java.util.OptionalInt;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

/**
 * The plan of the business of the transaction and what it allows (F4-03, ADR 0156). Admin actions that add a branch, a
 * register, a person or a product ask {@link #requireRoomFor} inside their own transaction; the sale, the sync and the
 * enrollment of a register with a key already issued never ask, so a business over its limit, or offline, keeps
 * selling. A business without a row in {@code tenant_plan} was set up by hand and is on {@link Plan#INTERNAL}.
 */
@Service
public class PlanLimits {

    private final JdbcTemplate jdbc;
    private final Clock clock;

    /**
     * Creates the service.
     *
     * @param jdbc  the application connection; row-level security pins the business
     * @param clock where the time comes from, to tell a live enrollment key from an expired one
     */
    PlanLimits(JdbcTemplate jdbc, Clock clock) {
        this.jdbc = jdbc;
        this.clock = clock;
    }

    /**
     * What the business uses of each limited resource, next to what its plan allows.
     *
     * @param plan  the plan of the business
     * @param usage how many of each resource it has
     */
    public record Usage(Plan plan, Map<LimitedResource, Long> usage) {

        /**
         * Tells whether the business has more of a resource than its plan allows, which happens after a downgrade or
         * when registers created products while offline.
         *
         * @param resource what is counted
         * @return whether it is over the limit
         */
        public boolean exceeds(LimitedResource resource) {
            OptionalInt limit = plan.limitOf(resource);
            return limit.isPresent() && usage.get(resource) > limit.getAsInt();
        }
    }

    /**
     * Reads the plan of the business of the current transaction.
     *
     * @return the plan; {@link Plan#INTERNAL} when the business has none recorded
     */
    @Transactional(readOnly = true)
    public Plan currentPlan() {
        return planOf(jdbc.queryForList("SELECT plan FROM tenant_plan", String.class));
    }

    /**
     * Counts every limited resource of the business.
     *
     * @return the plan and the counts
     */
    @Transactional(readOnly = true)
    public Usage usage() {
        Map<LimitedResource, Long> counts = new EnumMap<>(LimitedResource.class);
        for (LimitedResource resource : LimitedResource.values()) {
            counts.put(resource, count(resource));
        }
        return new Usage(currentPlan(), counts);
    }

    /**
     * Refuses an admin action that would add more of a resource than the plan allows. It must run inside the
     * transaction that adds them: it locks the plan row, so two admins adding at the same time cannot both pass.
     *
     * @param resource what the action adds
     * @param adding   how many it adds, at least 1
     * @throws PlanLimitReachedException if they do not fit
     */
    @Transactional(propagation = Propagation.MANDATORY)
    public void requireRoomFor(LimitedResource resource, int adding) {
        if (adding < 1) {
            throw new IllegalArgumentException("adding must be at least 1");
        }
        Plan plan = planOf(jdbc.queryForList("SELECT plan FROM tenant_plan FOR UPDATE", String.class));
        OptionalInt limit = plan.limitOf(resource);
        if (limit.isEmpty()) {
            return;
        }
        long used = count(resource);
        if (used + adding > limit.getAsInt()) {
            throw new PlanLimitReachedException(plan, resource, limit.getAsInt(), used);
        }
    }

    /**
     * Refuses turning on a module the plan of the business does not include (ADR 0160). Only turning a module on asks:
     * a module that was already on stays on and can always be turned off.
     *
     * @param module the module being turned on
     * @throws PlanModuleUnavailableException if the plan does not include it
     */
    @Transactional(readOnly = true)
    public void requireModule(PlanModule module) {
        Plan plan = currentPlan();
        if (!plan.modules().contains(module)) {
            throw new PlanModuleUnavailableException(plan, module);
        }
    }

    /**
     * Puts the business of the current transaction on a plan, creating its row or replacing it.
     *
     * @param plan    the plan
     * @param actorId who decided it, or {@code null} for the system
     */
    @Transactional(propagation = Propagation.MANDATORY)
    public void assign(Plan plan, UUID actorId) {
        jdbc.update("""
                INSERT INTO tenant_plan (plan, changed_by) VALUES (?, ?)
                ON CONFLICT (tenant_id) DO UPDATE SET plan = excluded.plan, changed_by = excluded.changed_by, changed_at = now()
                """, plan.code(), actorId);
    }

    private static Plan planOf(List<String> stored) {
        return stored.isEmpty() ? Plan.INTERNAL : Plan.fromCode(stored.get(0)).orElse(Plan.INTERNAL);
    }

    private long count(LimitedResource resource) {
        Long count = switch (resource) {
            case BRANCHES -> jdbc.queryForObject("SELECT count(*) FROM branch", Long.class);
            case REGISTERS -> jdbc.queryForObject("""
                    SELECT (SELECT count(*) FROM register r
                            WHERE r.kind = 'device' AND NOT EXISTS (SELECT 1 FROM register_device d
                                              WHERE d.register_id = r.id AND d.revoked_at IS NOT NULL))
                         + (SELECT count(*) FROM enrollment_code c
                            WHERE c.redeemed_at IS NULL AND c.register_id IS NULL AND c.expires_at > ?)
                    """, Long.class, Timestamp.from(clock.instant()));
            case USERS -> jdbc.queryForObject("SELECT count(*) FROM app_user WHERE active", Long.class);
            case PRODUCTS -> jdbc.queryForObject("SELECT count(*) FROM product WHERE deleted_at IS NULL", Long.class);
        };
        return count == null ? 0 : count;
    }
}
