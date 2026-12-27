package io.github.mauriciotorrez1.pos.core.dining;

import io.github.mauriciotorrez1.pos.core.reporting.AuditEntry;
import io.github.mauriciotorrez1.pos.core.reporting.AuditLog;
import io.github.mauriciotorrez1.pos.core.tenancy.Plan;
import io.github.mauriciotorrez1.pos.core.tenancy.PlanLimits;
import io.github.mauriciotorrez1.pos.core.tenancy.PlanModule;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * The modules the owner turned on for the business (ADR 0158). Every module starts off, so a business that turns none on
 * sells exactly as the hardware store does.
 */
@Service
public class BusinessModules {

    /** Tables and kitchen tickets (F4-19). */
    public static final String DINING = "dining";
    /** The report of sales with a prescription (F4-21). */
    public static final String PHARMACY = "pharmacy";
    /** Every module, in the order the panel shows them. */
    public static final List<String> ALL = List.of(DINING, PHARMACY);

    private final JdbcTemplate jdbc;
    private final AuditLog auditLog;
    private final PlanLimits plans;

    BusinessModules(JdbcTemplate jdbc, AuditLog auditLog, PlanLimits plans) {
        this.jdbc = jdbc;
        this.auditLog = auditLog;
        this.plans = plans;
    }

    /**
     * Which modules the plan of the business lets the owner turn on (ADR 0160).
     *
     * @param plan      the plan of the business
     * @param available every module with whether the plan includes it, in the order the panel shows them
     */
    public record Availability(Plan plan, Map<String, Boolean> available) {
    }

    /**
     * Says which modules the plan of the business includes. A module that is on but not included stays on: it was
     * turned on before the plans counted it, and only turning it on again is refused.
     *
     * @return the plan and every module with whether it may be turned on
     */
    @Transactional(readOnly = true)
    public Availability availability() {
        Plan plan = plans.currentPlan();
        Map<String, Boolean> available = new LinkedHashMap<>();
        ALL.forEach(module -> available.put(module, plan.modules().contains(planModule(module))));
        return new Availability(plan, available);
    }

    /**
     * Says which modules are on.
     *
     * @return every module with whether it is on
     */
    @Transactional(readOnly = true)
    public Map<String, Boolean> list() {
        Map<String, Boolean> modules = new LinkedHashMap<>();
        ALL.forEach(module -> modules.put(module, false));
        jdbc.query("SELECT module, enabled FROM business_module", rs -> {
            modules.put(rs.getString("module"), rs.getBoolean("enabled"));
        });
        return modules;
    }

    /**
     * Turns a module on or off. Turning it off keeps its data: the tables, the stations and the past sales stay. Turning
     * it on needs a plan that includes it (ADR 0160); a module already on is left as it is.
     *
     * @param actorId who changed it
     * @param module  {@code dining} or {@code pharmacy}
     * @param enabled whether it is on
     * @return every module with whether it is on
     * @throws InvalidDiningException if the module is not one of them
     * @throws io.github.mauriciotorrez1.pos.core.tenancy.PlanModuleUnavailableException if it is off and the plan
     *                                                                                   does not include it
     */
    @Transactional
    public Map<String, Boolean> set(UUID actorId, String module, boolean enabled) {
        if (!ALL.contains(module)) {
            throw new InvalidDiningException("module must be one of " + ALL);
        }
        boolean before = list().get(module);
        if (enabled && !before) {
            plans.requireModule(planModule(module));
        }
        jdbc.update("""
                INSERT INTO business_module (module, enabled, updated_by) VALUES (?, ?, ?)
                ON CONFLICT (tenant_id, module) DO UPDATE SET enabled = excluded.enabled, updated_by = excluded.updated_by, updated_at = now()
                """, module, enabled, actorId);
        UUID tenantId = jdbc.queryForObject("SELECT current_tenant_id()", UUID.class);
        auditLog.record(new AuditEntry(actorId, "business_module.set", "business_module", tenantId,
                "{\"" + module + "\":" + before + "}", "{\"" + module + "\":" + enabled + "}"));
        return list();
    }

    private static PlanModule planModule(String module) {
        return PlanModule.fromKey(module).orElseThrow(() -> new IllegalStateException("No plan module for " + module));
    }
}
