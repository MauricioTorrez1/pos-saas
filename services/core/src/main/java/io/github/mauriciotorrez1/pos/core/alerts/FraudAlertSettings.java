package io.github.mauriciotorrez1.pos.core.alerts;

import io.github.mauriciotorrez1.pos.core.reporting.AuditEntry;
import io.github.mauriciotorrez1.pos.core.reporting.AuditLog;
import io.github.mauriciotorrez1.pos.tenant.TenantContext;
import java.util.List;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.json.JsonMapper;

/**
 * The thresholds of the fraud alerts of the current business. A business that never changed them has no row and uses
 * {@link FraudAlertThresholds#DEFAULTS}, so nothing has to be seeded when a business is created.
 */
@Service
public class FraudAlertSettings {

    private final JdbcTemplate jdbc;
    private final TransactionTemplate transaction;
    private final AuditLog auditLog;
    private final JsonMapper json;

    FraudAlertSettings(JdbcTemplate jdbc, TransactionTemplate transaction, AuditLog auditLog, JsonMapper json) {
        this.jdbc = jdbc;
        this.transaction = transaction;
        this.auditLog = auditLog;
        this.json = json;
    }

    /**
     * Reads the thresholds in force. Joins the caller's transaction when there is one.
     *
     * @return the thresholds of the business, or the defaults when it never chose
     */
    public FraudAlertThresholds current() {
        List<FraudAlertThresholds> stored = transaction.execute(status -> jdbc.query("""
                SELECT return_spike_enabled, return_spike_min_count, return_spike_multiplier_pct, cut_shortage_enabled,
                       cut_shortage_min_cents, cut_shortage_min_count, price_drop_enabled, price_drop_min_pct,
                       off_hours_enabled, off_hours_max_share_bp, daily_cap, email_enabled
                FROM fraud_alert_setting""", (row, index) -> new FraudAlertThresholds(
                row.getBoolean(1), row.getInt(2), row.getInt(3), row.getBoolean(4), row.getLong(5), row.getInt(6),
                row.getBoolean(7), row.getInt(8), row.getBoolean(9), row.getInt(10), row.getInt(11), row.getBoolean(12))));
        return stored == null || stored.isEmpty() ? FraudAlertThresholds.DEFAULTS : stored.get(0);
    }

    /**
     * Replaces the thresholds and records the change in the audit log. Sending the values in force changes nothing.
     *
     * @param next    the new thresholds
     * @param actorId the owner who changes them
     * @return the thresholds now in force
     * @throws IllegalArgumentException when a value is out of range
     */
    public FraudAlertThresholds change(FraudAlertThresholds next, UUID actorId) {
        if (!next.invalidFields().isEmpty()) {
            throw new IllegalArgumentException("Out of range: " + next.invalidFields());
        }
        return transaction.execute(status -> {
            FraudAlertThresholds previous = current();
            if (previous.equals(next)) {
                return previous;
            }
            upsert(next, actorId);
            auditLog.record(new AuditEntry(actorId, "fraud_alert.settings.changed", "fraud_alert_setting",
                    TenantContext.current().orElseThrow(), json.writeValueAsString(previous), json.writeValueAsString(next)));
            return next;
        });
    }

    private void upsert(FraudAlertThresholds next, UUID actorId) {
        jdbc.update("""
                INSERT INTO fraud_alert_setting (return_spike_enabled, return_spike_min_count, return_spike_multiplier_pct,
                    cut_shortage_enabled, cut_shortage_min_cents, cut_shortage_min_count, price_drop_enabled,
                    price_drop_min_pct, off_hours_enabled, off_hours_max_share_bp, daily_cap, email_enabled, updated_by)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT (tenant_id) DO UPDATE SET
                    return_spike_enabled = EXCLUDED.return_spike_enabled,
                    return_spike_min_count = EXCLUDED.return_spike_min_count,
                    return_spike_multiplier_pct = EXCLUDED.return_spike_multiplier_pct,
                    cut_shortage_enabled = EXCLUDED.cut_shortage_enabled,
                    cut_shortage_min_cents = EXCLUDED.cut_shortage_min_cents,
                    cut_shortage_min_count = EXCLUDED.cut_shortage_min_count,
                    price_drop_enabled = EXCLUDED.price_drop_enabled,
                    price_drop_min_pct = EXCLUDED.price_drop_min_pct,
                    off_hours_enabled = EXCLUDED.off_hours_enabled,
                    off_hours_max_share_bp = EXCLUDED.off_hours_max_share_bp,
                    daily_cap = EXCLUDED.daily_cap,
                    email_enabled = EXCLUDED.email_enabled,
                    updated_by = EXCLUDED.updated_by, updated_at = now()
                """, next.returnSpikeEnabled(), next.returnSpikeMinCount(), next.returnSpikeMultiplierPct(),
                next.cutShortageEnabled(), next.cutShortageMinCents(), next.cutShortageMinCount(), next.priceDropEnabled(),
                next.priceDropMinPct(), next.offHoursEnabled(), next.offHoursMaxShareBp(), next.dailyCap(),
                next.emailEnabled(), actorId);
    }
}
