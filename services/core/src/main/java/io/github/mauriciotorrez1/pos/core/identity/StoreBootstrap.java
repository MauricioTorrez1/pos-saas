package io.github.mauriciotorrez1.pos.core.identity;

import io.github.mauriciotorrez1.pos.id.Uuid7;
import java.security.SecureRandom;
import java.time.Clock;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import java.util.regex.Pattern;
import javax.sql.DataSource;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DataSourceTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * Sets up a store in an empty production database and issues the key that connects its register (E1-82, ADR 0117).
 * It runs from the operator command while production has no sign-in, with the role that owns the tables, because only
 * that role can see whether the business already exists. Everything happens in one transaction, so a failure leaves
 * nothing half made, and running it again creates nothing twice: it only issues a new key.
 */
public final class StoreBootstrap {

    private static final Pattern CODE = Pattern.compile("[A-Z0-9]{1,10}");
    private static final int MAX_NAME_LENGTH = 80;

    private final JdbcTemplate jdbc;
    private final TransactionTemplate transaction;
    private final Clock clock;
    private final SecureRandom random = new SecureRandom();

    /**
     * Creates the bootstrap.
     *
     * @param dataSource a connection with the role that owns the tables (the migrator), never the application role
     * @param clock      where the time comes from
     */
    public StoreBootstrap(DataSource dataSource, Clock clock) {
        this.jdbc = new JdbcTemplate(dataSource);
        this.transaction = new TransactionTemplate(new DataSourceTransactionManager(dataSource));
        this.clock = clock;
    }

    /**
     * What the store should look like.
     *
     * @param tenantName   the name of the business, such as {@code Tlapalería}; found again by this name, ignoring case
     * @param branchCode   the code of the branch, 1 to 10 uppercase letters or digits
     * @param branchName   the display name of the branch
     * @param registerCode the code of the register, which prefixes its folios
     * @param registerName the display name of the register
     */
    public record StorePlan(String tenantName, String branchCode, String branchName, String registerCode, String registerName) {

        /**
         * Checks every value before anything touches the database.
         *
         * @throws IllegalArgumentException with the first value that is not valid
         */
        public StorePlan {
            requireName("tenant name", tenantName);
            requireCode("branch code", branchCode);
            requireName("branch name", branchName);
            requireCode("register code", registerCode);
            requireName("register name", registerName);
        }
    }

    /**
     * What the bootstrap found or made, and the key to type on the register.
     *
     * @param tenantId        the business
     * @param branchId        its branch
     * @param registerId      its register, which the key enrolls
     * @param createdTenant   whether the business was created now
     * @param createdBranch   whether the branch was created now
     * @param createdRegister whether the register was created now
     * @param key             the key, such as {@code K7M4-Q2XP}, shown only now
     * @param expiresAt       when the key stops working
     */
    public record BootstrapResult(UUID tenantId, UUID branchId, UUID registerId, boolean createdTenant, boolean createdBranch,
                                  boolean createdRegister, String key, Instant expiresAt) {

        @Override
        public String toString() {
            return "BootstrapResult[tenantId=" + tenantId + ", branchId=" + branchId + ", registerId=" + registerId
                    + ", key=<redacted>, expiresAt=" + expiresAt + "]";
        }
    }

    /**
     * Creates what is missing and issues a key for the register.
     *
     * @param plan the store to find or create
     * @return what was found or made, with the key
     * @throws IllegalStateException if the role cannot see every business, if two businesses have the name, or if the
     *                               register exists in another branch
     */
    public BootstrapResult run(StorePlan plan) {
        return transaction.execute(status -> {
            requireRoleThatSeesEveryBusiness();
            List<UUID> tenants = jdbc.queryForList("SELECT id FROM tenant WHERE lower(name) = lower(?)", UUID.class, plan.tenantName());
            if (tenants.size() > 1) {
                throw new IllegalStateException("Two businesses are named " + plan.tenantName() + "; pick the register by hand");
            }
            boolean createdTenant = tenants.isEmpty();
            UUID tenantId = createdTenant ? Uuid7.next() : tenants.get(0);
            // Columns that default to current_tenant_id() need it, and RLS checks it on every write.
            jdbc.queryForObject("SELECT set_config('app.tenant_id', ?, true)", String.class, tenantId.toString());
            if (createdTenant) {
                jdbc.update("INSERT INTO tenant (id, name) VALUES (?, ?)", tenantId, plan.tenantName().strip());
                // A business the operator sets up by hand has no limits (ADR 0156).
                jdbc.update("INSERT INTO tenant_plan (tenant_id, plan) VALUES (?, 'internal')", tenantId);
            }
            List<UUID> branches = jdbc.queryForList("SELECT id FROM branch WHERE tenant_id = ? AND code = ?", UUID.class, tenantId, plan.branchCode());
            boolean createdBranch = branches.isEmpty();
            UUID branchId = createdBranch ? Uuid7.next() : branches.get(0);
            if (createdBranch) {
                // The first branch of a business is its main one (ADR 0151).
                jdbc.update("""
                        INSERT INTO branch (id, tenant_id, code, name, is_main)
                        VALUES (?, ?, ?, ?, NOT EXISTS (SELECT 1 FROM branch WHERE tenant_id = ?))
                        """, branchId, tenantId, plan.branchCode(), plan.branchName().strip(), tenantId);
            }
            List<UUID[]> registers = jdbc.query("SELECT id, branch_id FROM register WHERE tenant_id = ? AND code = ?",
                    (rs, row) -> new UUID[] {rs.getObject("id", UUID.class), rs.getObject("branch_id", UUID.class)}, tenantId, plan.registerCode());
            boolean createdRegister = registers.isEmpty();
            UUID registerId = createdRegister ? Uuid7.next() : registers.get(0)[0];
            if (createdRegister) {
                jdbc.update("INSERT INTO register (id, tenant_id, branch_id, code, name) VALUES (?, ?, ?, ?, ?)", registerId, tenantId, branchId,
                        plan.registerCode(), plan.registerName().strip());
            } else if (!registers.get(0)[1].equals(branchId)) {
                throw new IllegalStateException("The register " + plan.registerCode() + " belongs to another branch");
            }
            UUID codeId = Uuid7.next();
            Instant expiresAt = clock.instant().plus(EnrollmentService.CODE_TTL);
            String key = EnrollmentService.insertWithFreshKey(jdbc, random, new EnrollmentService.NewCode(codeId, branchId, plan.registerCode(),
                    plan.registerName().strip(), null, expiresAt, registerId));
            jdbc.update("""
                    INSERT INTO audit_log (id, actor_id, action, entity_type, entity_id, new_value)
                    VALUES (?, NULL, 'register.enrollment_code_issued', 'enrollment_code', ?, ?::jsonb)
                    """, Uuid7.next(), codeId, "{\"branch_id\": \"" + branchId + "\", \"register_code\": \"" + plan.registerCode()
                    + "\", \"expires_at\": \"" + expiresAt + "\", \"issued_by\": \"operator\"}");
            return new BootstrapResult(tenantId, branchId, registerId, createdTenant, createdBranch, createdRegister,
                    EnrollmentKey.format(key), expiresAt);
        });
    }

    /** Without this check the application role would see no business, and the bootstrap would create a second one. */
    private void requireRoleThatSeesEveryBusiness() {
        Boolean sees = jdbc.queryForObject("SELECT rolsuper OR rolbypassrls FROM pg_roles WHERE rolname = current_user", Boolean.class);
        if (!Boolean.TRUE.equals(sees)) {
            throw new IllegalStateException("Run the bootstrap with the migrator role: this role cannot see every business");
        }
    }

    private static void requireCode(String what, String value) {
        if (value == null || !CODE.matcher(value).matches()) {
            throw new IllegalArgumentException(what + " must be 1 to 10 uppercase letters or digits");
        }
    }

    private static void requireName(String what, String value) {
        if (value == null || value.isBlank() || value.strip().length() > MAX_NAME_LENGTH) {
            throw new IllegalArgumentException(what + " must have 1 to " + MAX_NAME_LENGTH + " characters");
        }
    }
}
