package io.github.mauriciotorrez1.pos.core.catalog;

import io.github.mauriciotorrez1.pos.core.reporting.AuditEntry;
import io.github.mauriciotorrez1.pos.core.reporting.AuditLog;
import io.github.mauriciotorrez1.pos.tenant.TenantContext;
import java.util.List;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * The pricing settings of the current business (ADR 0136): today only the minimum margin the owner accepts, which the
 * combos of the analytics service respect (ADR 0134). A business that never changed it has no row and uses the
 * default, so nothing has to be seeded when a business is created.
 */
@Service
public class PricingSettings {

    /** 15 %, the default of the analytics service too. */
    public static final int DEFAULT_MIN_MARGIN_BASIS_POINTS = 1_500;
    /** 90 %: above it no combo could ever be proposed, and the analytics service refuses it. */
    public static final int MAX_MIN_MARGIN_BASIS_POINTS = 9_000;

    private final JdbcTemplate jdbc;
    private final TransactionTemplate transaction;
    private final AuditLog auditLog;

    PricingSettings(JdbcTemplate jdbc, TransactionTemplate transaction, AuditLog auditLog) {
        this.jdbc = jdbc;
        this.transaction = transaction;
        this.auditLog = auditLog;
    }

    /**
     * Reads the minimum margin of the current business. Joins the caller's transaction when there is one.
     *
     * @return the minimum margin in basis points over the price before VAT, or the default when never chosen
     */
    public int minMarginBasisPoints() {
        List<Integer> stored = transaction.execute(status -> jdbc.queryForList(
                "SELECT min_margin_bp FROM pricing_setting", Integer.class));
        return stored == null || stored.isEmpty() ? DEFAULT_MIN_MARGIN_BASIS_POINTS : stored.get(0);
    }

    /**
     * Changes the minimum margin of the current business and records who changed it. Setting the value it already has
     * changes nothing and records nothing.
     *
     * @param basisPoints the new minimum, between 0 and {@value #MAX_MIN_MARGIN_BASIS_POINTS}
     * @param actorId the user who changes it
     * @return the minimum now in force
     * @throws IllegalArgumentException when the minimum is out of range
     */
    public int changeMinMarginBasisPoints(int basisPoints, UUID actorId) {
        if (!isValidMinMargin(basisPoints)) {
            throw new IllegalArgumentException("The minimum margin must be between 0 and " + MAX_MIN_MARGIN_BASIS_POINTS);
        }
        Integer result = transaction.execute(status -> {
            int previous = minMarginBasisPoints();
            if (previous == basisPoints) {
                return basisPoints;
            }
            jdbc.update("""
                    INSERT INTO pricing_setting (min_margin_bp, updated_by) VALUES (?, ?)
                    ON CONFLICT (tenant_id) DO UPDATE
                        SET min_margin_bp = EXCLUDED.min_margin_bp,
                            updated_by = EXCLUDED.updated_by, updated_at = now()
                    """, basisPoints, actorId);
            auditLog.record(new AuditEntry(actorId, "pricing.settings.changed", "pricing_setting",
                    TenantContext.current().orElseThrow(), json(previous), json(basisPoints)));
            return basisPoints;
        });
        return result == null ? basisPoints : result;
    }

    /**
     * Tells whether a minimum margin is within the range the core and the analytics service accept.
     *
     * @param basisPoints the candidate minimum
     * @return {@code true} when it is between 0 and {@value #MAX_MIN_MARGIN_BASIS_POINTS}
     */
    public static boolean isValidMinMargin(int basisPoints) {
        return basisPoints >= 0 && basisPoints <= MAX_MIN_MARGIN_BASIS_POINTS;
    }

    private static String json(int basisPoints) {
        return "{\"minMarginBasisPoints\":" + basisPoints + "}";
    }
}
