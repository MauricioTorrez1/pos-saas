package io.github.mauriciotorrez1.pos.core.invoicing;

import io.github.mauriciotorrez1.pos.core.reporting.AuditEntry;
import io.github.mauriciotorrez1.pos.core.reporting.AuditLog;
import io.github.mauriciotorrez1.pos.tenant.TenantContext;
import java.util.List;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * The invoicing settings of the current business (ADR 0093). A business that never changed them has no row and uses
 * the defaults, so nothing has to be seeded when a business is created.
 */
@Service
public class InvoicingSettings {

    private final JdbcTemplate jdbc;
    private final TransactionTemplate transaction;
    private final AuditLog auditLog;

    InvoicingSettings(JdbcTemplate jdbc, TransactionTemplate transaction, AuditLog auditLog) {
        this.jdbc = jdbc;
        this.transaction = transaction;
        this.auditLog = auditLog;
    }

    /**
     * Reads what the current business does with a sale already in a stamped global. Joins the caller's transaction
     * when there is one, so the answer is the one the caller acts on.
     *
     * @return the policy, or the default when the business never chose one
     */
    public SaleInGlobalPolicy saleInGlobalPolicy() {
        List<String> stored = transaction.execute(status -> jdbc.queryForList(
                "SELECT sale_in_global_policy FROM invoicing_setting", String.class));
        return stored == null || stored.isEmpty()
                ? SaleInGlobalPolicy.DEFAULT
                : SaleInGlobalPolicy.fromWireName(stored.get(0)).orElse(SaleInGlobalPolicy.DEFAULT);
    }

    /**
     * Changes what the current business does with a sale already in a stamped global, and records who changed it.
     * Setting the value it already has changes nothing and records nothing.
     *
     * @param policy the new policy
     * @param actorId the user who changes it
     * @return the policy now in force
     */
    public SaleInGlobalPolicy changeSaleInGlobalPolicy(SaleInGlobalPolicy policy, UUID actorId) {
        return transaction.execute(status -> {
            SaleInGlobalPolicy previous = saleInGlobalPolicy();
            if (previous == policy) {
                return policy;
            }
            jdbc.update("""
                    INSERT INTO invoicing_setting (sale_in_global_policy, updated_by) VALUES (?, ?)
                    ON CONFLICT (tenant_id) DO UPDATE
                        SET sale_in_global_policy = EXCLUDED.sale_in_global_policy,
                            updated_by = EXCLUDED.updated_by, updated_at = now()
                    """, policy.wireName(), actorId);
            auditLog.record(new AuditEntry(actorId, "invoicing.settings.changed", "invoicing_setting",
                    TenantContext.current().orElseThrow(), json(previous), json(policy)));
            return policy;
        });
    }

    private static String json(SaleInGlobalPolicy policy) {
        return "{\"saleInGlobalPolicy\":\"" + policy.wireName() + "\"}";
    }
}
