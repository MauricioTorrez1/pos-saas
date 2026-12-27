package io.github.mauriciotorrez1.pos.core.identity;

import io.github.mauriciotorrez1.pos.core.reporting.AuditEntry;
import io.github.mauriciotorrez1.pos.core.reporting.AuditLog;
import io.github.mauriciotorrez1.pos.core.tenancy.LimitedResource;
import io.github.mauriciotorrez1.pos.core.tenancy.PlanLimits;
import io.github.mauriciotorrez1.pos.id.Uuid7;
import io.github.mauriciotorrez1.pos.tenant.TenantContext;
import java.security.SecureRandom;
import java.sql.Timestamp;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.regex.Pattern;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * Enrolls a register (F0-15, ADR 0043; short keys since E1-82, ADR 0117). An owner or manager, or the operator command,
 * issues a key of 8 characters that expires in 15 minutes and works once; the register trades it for a device token.
 * The key carries no business: the core finds it by its hash alone. Only SHA-256 hashes of the key and of the token are
 * stored, and neither value reaches a log or the audit log.
 */
@Service
public class EnrollmentService {

    /** How long a code can be redeemed after it is issued. */
    static final Duration CODE_TTL = Duration.ofMinutes(15);

    /** How many times a new key is drawn when it collides with one already stored. */
    static final int ISSUE_ATTEMPTS = 5;

    private static final Pattern REGISTER_CODE = Pattern.compile("[A-Z0-9]{1,10}");

    private final JdbcTemplate jdbc;
    private final TransactionTemplate transaction;
    private final AuditLog auditLog;
    private final EnrollmentAttemptGuard guard;
    private final Clock clock;
    private final PlanLimits plans;
    private final SecureRandom random = new SecureRandom();

    EnrollmentService(JdbcTemplate jdbc, TransactionTemplate transaction, AuditLog auditLog, EnrollmentAttemptGuard guard, Clock clock,
                      PlanLimits plans) {
        this.plans = plans;
        this.jdbc = jdbc;
        this.transaction = transaction;
        this.auditLog = auditLog;
        this.guard = guard;
        this.clock = clock;
    }

    /**
     * Issues a one-time key for a register that does not exist yet. Call it inside the tenant of the caller.
     *
     * @param actor        the owner or manager who issues it
     * @param branchId     the branch the register will belong to
     * @param registerCode the code of the register, which prefixes its folios: 1 to 10 uppercase letters or digits
     * @param registerName the display name of the register
     * @return the key, shown only now, and when it expires
     * @throws InvalidRequestDataException if the register code or name is not valid
     * @throws BranchNotFoundException     if the branch is not in the business
     * @throws RegisterCodeTakenException  if a register already uses that code
     */
    public IssuedEnrollmentCode issue(AppUser actor, UUID branchId, String registerCode, String registerName) {
        if (registerCode == null || !REGISTER_CODE.matcher(registerCode).matches()) {
            throw new InvalidRequestDataException("registerCode must be 1 to 10 uppercase letters or digits");
        }
        if (registerName == null || registerName.isBlank() || registerName.length() > 80) {
            throw new InvalidRequestDataException("registerName must have 1 to 80 characters");
        }
        return transaction.execute(status -> {
            requireBranch(branchId);
            if (registerCodeExists(registerCode)) {
                throw new RegisterCodeTakenException(registerCode);
            }
            // A key for a new register counts as a register (ADR 0156); enrolling with a key already issued never does.
            plans.requireRoomFor(LimitedResource.REGISTERS, 1);
            UUID id = Uuid7.next();
            Instant expiresAt = clock.instant().plus(CODE_TTL);
            String key = insertWithFreshKey(jdbc, random,
                    new NewCode(id, branchId, registerCode, registerName.strip(), actor.id(), expiresAt, null));
            auditLog.record(new AuditEntry(actor.id(), "register.enrollment_code_issued", "enrollment_code", id, null,
                    "{\"branch_id\": \"" + branchId + "\", \"register_code\": \"" + registerCode
                            + "\", \"expires_at\": \"" + expiresAt + "\"}"));
            return new IssuedEnrollmentCode(id, EnrollmentKey.format(key), expiresAt);
        });
    }

    /**
     * A code about to be stored, without its key.
     *
     * @param id               the UUIDv7 of the code
     * @param branchId         the branch of the register
     * @param registerCode     the code of the register
     * @param registerName     the display name of the register
     * @param createdBy        the person who issued it, or null for the operator command
     * @param expiresAt        when it stops working
     * @param targetRegisterId the register it enrolls again, or null to create a new one
     */
    record NewCode(UUID id, UUID branchId, String registerCode, String registerName, UUID createdBy, Instant expiresAt,
                   UUID targetRegisterId) {
    }

    /**
     * Stores a code under a key nobody else holds. A collision of two keys of 40 bits is rare but possible, and a failed
     * insert would abort the transaction in PostgreSQL, so the insert skips a taken hash and draws again.
     *
     * @param jdbc   the connection, inside a transaction pinned to the business of the code
     * @param random the source of the key
     * @param code   what to store
     * @return the key that was stored, without the dash
     */
    static String insertWithFreshKey(JdbcTemplate jdbc, SecureRandom random, NewCode code) {
        for (int attempt = 0; attempt < ISSUE_ATTEMPTS; attempt++) {
            String key = EnrollmentKey.generate(random);
            int stored = jdbc.update("""
                    INSERT INTO enrollment_code (id, branch_id, register_code, register_name, code_hash, created_by, expires_at,
                                                 target_register_id)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (code_hash) DO NOTHING
                    """, code.id(), code.branchId(), code.registerCode(), code.registerName(), EnrollmentKey.hash(key),
                    code.createdBy(), Timestamp.from(code.expiresAt()), code.targetRegisterId());
            if (stored == 1) {
                return key;
            }
        }
        throw new IllegalStateException("Could not draw an unused enrollment key");
    }

    /**
     * Trades a key for a register and its device token. The key is spent by one conditional update, so two requests
     * with the same key cannot both succeed, and an unknown, used or expired key all fail the same way and count as a
     * failed attempt. The same register may repeat the call with the same request id after a lost answer: it then gets
     * a fresh token for the same register instead of an error.
     *
     * @param typedKey  the key as typed or scanned, with or without the dash
     * @param requestId the UUIDv7 the register made for this attempt, or null if it does not retry
     * @param client    the address of the caller, for the attempt limit
     * @return the register, its token (shown only now) and the PIN hashes of the business
     * @throws TooManyEnrollmentAttemptsException if too many wrong keys arrived lately
     * @throws InvalidEnrollmentCodeException     if the key is unknown, used or expired
     * @throws RegisterCodeTakenException         if a register took the code meanwhile; the key stays unspent
     */
    public Enrollment enroll(String typedKey, UUID requestId, String client) {
        guard.check(client);
        Optional<String> key = EnrollmentKey.normalize(typedKey);
        // A register enrolled from a signed-in browser sends that business; the key alone decides which one it joins.
        Optional<UUID> tenant = key.flatMap(found -> TenantContext.callWithout(() -> tenantOfKey(found)));
        if (tenant.isEmpty()) {
            guard.recordFailure(client);
            throw new InvalidEnrollmentCodeException();
        }
        String hash = EnrollmentKey.hash(key.get());
        Optional<Enrollment> enrolled = TenantContext.callAs(tenant.get(), () -> transaction.execute(status -> redeem(tenant.get(), hash, requestId)
                .or(() -> retry(tenant.get(), hash, requestId))));
        if (enrolled == null || enrolled.isEmpty()) {
            guard.recordFailure(client);
            throw new InvalidEnrollmentCodeException();
        }
        return enrolled.get();
    }

    /** Finds the business of a key with no business pinned, through the lookup policy of V31. */
    private Optional<UUID> tenantOfKey(String key) {
        if (TenantContext.current().isPresent()) {
            throw new IllegalStateException("A key must be looked up without a business pinned");
        }
        return transaction.execute(status -> {
            jdbc.queryForObject("SELECT set_config('app.enrollment_code_hash', ?, true)", String.class, EnrollmentKey.hash(key));
            return jdbc.queryForList("SELECT tenant_id FROM enrollment_code WHERE code_hash = ?", UUID.class, EnrollmentKey.hash(key))
                    .stream().findFirst();
        });
    }

    private Optional<Enrollment> redeem(UUID tenantId, String hash, UUID requestId) {
        Instant now = clock.instant();
        List<Pending> spent = jdbc.query("""
                        UPDATE enrollment_code SET redeemed_at = ?, redeem_request_id = ?
                        WHERE code_hash = ? AND redeemed_at IS NULL AND expires_at > ?
                        RETURNING id, branch_id, register_code, register_name, target_register_id
                        """,
                (rs, row) -> new Pending(rs.getObject("id", UUID.class), rs.getObject("branch_id", UUID.class),
                        rs.getString("register_code"), rs.getString("register_name"), rs.getObject("target_register_id", UUID.class)),
                Timestamp.from(now), requestId, hash, Timestamp.from(now));
        if (spent.isEmpty()) {
            return Optional.empty();
        }
        Pending pending = spent.get(0);
        String token = DeviceToken.generate(tenantId, random);
        UUID registerId = pending.targetRegisterId() == null ? createRegister(pending, token) : replaceCredential(pending, token);
        jdbc.update("UPDATE enrollment_code SET register_id = ? WHERE id = ?", registerId, pending.id());
        return Optional.of(new Enrollment(registerId, pending.branchId(), pending.registerCode(), token, usersWithPin()));
    }

    private UUID createRegister(Pending pending, String token) {
        UUID registerId = Uuid7.next();
        try {
            jdbc.update("INSERT INTO register (id, tenant_id, branch_id, code, name) VALUES (?, current_tenant_id(), ?, ?, ?)",
                    registerId, pending.branchId(), pending.registerCode(), pending.registerName());
        } catch (DuplicateKeyException e) {
            throw new RegisterCodeTakenException(pending.registerCode());
        }
        jdbc.update("INSERT INTO register_device (register_id, token_hash) VALUES (?, ?)", registerId, DeviceToken.hash(token));
        auditLog.record(new AuditEntry(null, "register.enrolled", "register", registerId, null,
                "{\"branch_id\": \"" + pending.branchId() + "\", \"code\": \"" + pending.registerCode() + "\"}"));
        return registerId;
    }

    /**
     * Enrolls a register the operator created, or enrolls one again: an old token stops working and a revocation is
     * lifted. Only the second case is a re-enrollment in the audit log.
     */
    private UUID replaceCredential(Pending pending, String token) {
        UUID registerId = pending.targetRegisterId();
        boolean hadCredential = !jdbc.queryForList("SELECT 1 FROM register_device WHERE register_id = ?", registerId).isEmpty();
        jdbc.update("""
                INSERT INTO register_device (register_id, token_hash) VALUES (?, ?)
                ON CONFLICT (register_id) DO UPDATE
                SET token_hash = EXCLUDED.token_hash, enrolled_at = now(), revoked_at = NULL, revoked_by = NULL
                """, registerId, DeviceToken.hash(token));
        auditLog.record(new AuditEntry(null, hadCredential ? "register.reenrolled" : "register.enrolled", "register", registerId, null,
                "{\"branch_id\": \"" + pending.branchId() + "\", \"code\": \"" + pending.registerCode() + "\"}"));
        return registerId;
    }

    /**
     * Answers again a register whose answer was lost: same key, same request id, within the life of a key after it was
     * spent. Its token is replaced, because the first one was never seen, and a revoked register is not brought back.
     */
    private Optional<Enrollment> retry(UUID tenantId, String hash, UUID requestId) {
        if (requestId == null) {
            return Optional.empty();
        }
        List<Pending> spent = jdbc.query("""
                        SELECT id, branch_id, register_code, register_name, register_id FROM enrollment_code
                        WHERE code_hash = ? AND redeem_request_id = ? AND register_id IS NOT NULL AND redeemed_at > ?
                        """,
                (rs, row) -> new Pending(rs.getObject("id", UUID.class), rs.getObject("branch_id", UUID.class),
                        rs.getString("register_code"), rs.getString("register_name"), rs.getObject("register_id", UUID.class)),
                hash, requestId, Timestamp.from(clock.instant().minus(CODE_TTL)));
        if (spent.isEmpty()) {
            return Optional.empty();
        }
        Pending pending = spent.get(0);
        String token = DeviceToken.generate(tenantId, random);
        int replaced = jdbc.update("UPDATE register_device SET token_hash = ? WHERE register_id = ? AND revoked_at IS NULL",
                DeviceToken.hash(token), pending.targetRegisterId());
        if (replaced == 0) {
            return Optional.empty();
        }
        return Optional.of(new Enrollment(pending.targetRegisterId(), pending.branchId(), pending.registerCode(), token, usersWithPin()));
    }

    /** The active users who have a PIN, with the hash the register needs to check PINs without internet. */
    private List<EnrolledUser> usersWithPin() {
        return jdbc.query("""
                SELECT u.id, u.display_name, u.role, p.pin_hash FROM app_user u JOIN user_pin p ON p.user_id = u.id
                WHERE u.active ORDER BY u.display_name, u.id
                """,
                (rs, row) -> new EnrolledUser(rs.getObject("id", UUID.class), rs.getString("display_name"),
                        Role.fromValue(rs.getString("role")).orElseThrow(), rs.getString("pin_hash")));
    }

    private void requireBranch(UUID branchId) {
        Integer found = jdbc.queryForObject("SELECT count(*) FROM branch WHERE id = ?", Integer.class, branchId);
        if (found == null || found == 0) {
            throw new BranchNotFoundException(branchId);
        }
    }

    private boolean registerCodeExists(String registerCode) {
        Integer found = jdbc.queryForObject("SELECT count(*) FROM register WHERE code = ?", Integer.class, registerCode);
        return found != null && found > 0;
    }

    private record Pending(UUID id, UUID branchId, String registerCode, String registerName, UUID targetRegisterId) {
    }
}
