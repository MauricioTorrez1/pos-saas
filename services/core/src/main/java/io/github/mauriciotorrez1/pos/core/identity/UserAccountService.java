package io.github.mauriciotorrez1.pos.core.identity;

import io.github.mauriciotorrez1.pos.core.reporting.AuditEntry;
import io.github.mauriciotorrez1.pos.core.reporting.AuditLog;
import io.github.mauriciotorrez1.pos.core.tenancy.LimitedResource;
import io.github.mauriciotorrez1.pos.core.tenancy.PlanLimits;
import java.util.List;
import java.util.Locale;
import java.util.Optional;
import java.util.UUID;
import java.util.regex.Pattern;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * The panel accounts of the people of a business (AUTH-05, ADR 0122): the owner invites them and deactivates them.
 *
 * <p>Every query runs in a transaction pinned to the business of the caller (ADR 0035), so an owner can neither
 * invite into nor deactivate someone of another business: the new rows take the business of the caller, and a user of
 * another business is simply not found. The call to the identity provider happens outside any transaction, so a slow
 * provider never holds a database connection.
 */
@Service
public class UserAccountService {

    private static final Logger LOG = LoggerFactory.getLogger(UserAccountService.class);
    private static final Pattern EMAIL = Pattern.compile("^[^\\s@]{1,64}@[^\\s@]{1,255}\\.[^\\s@]{2,}$");
    private static final int MAX_NAME_LENGTH = 80;

    private final JdbcTemplate jdbc;
    private final TransactionTemplate transaction;
    private final IdentityProviderAdmin provider;
    private final AuditLog auditLog;
    private final PlanLimits plans;

    UserAccountService(JdbcTemplate jdbc, TransactionTemplate transaction, IdentityProviderAdmin provider, AuditLog auditLog,
                       PlanLimits plans) {
        this.plans = plans;
        this.jdbc = jdbc;
        this.transaction = transaction;
        this.provider = provider;
        this.auditLog = auditLog;
    }

    /**
     * A person of the business as the user screen shows it. No e-mail: the core does not keep it.
     *
     * @param id          the user
     * @param displayName the name shown on screen
     * @param role         what the user may do: {@code owner}, {@code manager} or {@code cashier} (the base of a
     *                     custom role)
     * @param customRoleId the custom role of the user, or {@code null} (ADR 0142)
     * @param active      whether the user may still act
     * @param hasAccount  whether the user has an account of the panel
     * @param self        whether the user is the caller, who may not deactivate themself
     */
    public record UserAccount(UUID id, String displayName, String role, UUID customRoleId, boolean active,
                              boolean hasAccount, boolean self) {
    }

    /**
     * An invitation as the owner fills it in.
     *
     * @param email       the address that receives the invitation
     * @param displayName the name shown on screen
     * @param role        the role the person gets
     */
    public record Invitation(String email, String displayName, String role) {

        @Override
        public String toString() {
            return "Invitation[email=<redacted>, role=" + role + "]";
        }
    }

    /**
     * The result of an invitation.
     *
     * @param user     the new person
     * @param replayed {@code true} if the idempotency key had already created it
     */
    public record Invited(UserAccount user, boolean replayed) {
    }

    /**
     * Lists the people of the business of the caller, the active ones first.
     *
     * @param actor who asks
     * @return the people
     */
    public List<UserAccount> list(AppUser actor) {
        return transaction.execute(status -> jdbc.query("""
                        SELECT u.id, u.display_name, u.role, u.custom_role_id, u.active, i.auth_user_id IS NOT NULL AS has_account
                        FROM app_user u LEFT JOIN auth_identity i ON i.tenant_id = u.tenant_id AND i.app_user_id = u.id
                        ORDER BY u.active DESC, lower(u.display_name), u.id
                        """,
                (rs, row) -> new UserAccount(rs.getObject("id", UUID.class), rs.getString("display_name"),
                        rs.getString("role"), rs.getObject("custom_role_id", UUID.class), rs.getBoolean("active"),
                        rs.getBoolean("has_account"),
                        actor.id().equals(rs.getObject("id", UUID.class)))));
    }

    /**
     * Invites a person into the business of the caller: creates the account in the identity provider (which sends the
     * invitation e-mail), then the user and the link the token hook reads ({@code auth_identity}, ADR 0118), with an
     * audit entry. If the database part fails, the account is deleted again so nothing is left half done.
     *
     * @param actor          the owner who invites
     * @param idempotencyKey a UUIDv7 chosen by the panel; it becomes the id of the user, so a retry finds it
     * @param invitation     what the owner filled in
     * @return the new person
     * @throws InvalidRequestDataException           if a field is missing or malformed
     * @throws AccountAlreadyExistsException          if the address already has an account
     * @throws IdentityProviderNotConfiguredException if this deployment cannot invite
     * @throws IdentityProviderUnavailableException   if the provider failed
     */
    public Invited invite(AppUser actor, UUID idempotencyKey, Invitation invitation) {
        if (idempotencyKey == null || idempotencyKey.version() != 7) {
            throw new InvalidRequestDataException("Idempotency-Key must be a UUIDv7");
        }
        String email = invitation.email() == null ? "" : invitation.email().strip().toLowerCase(Locale.ROOT);
        String name = invitation.displayName() == null ? "" : invitation.displayName().strip();
        Role role = Role.fromValue(invitation.role())
                .orElseThrow(() -> new InvalidRequestDataException("role must be owner, manager or cashier"));
        if (!EMAIL.matcher(email).matches()) {
            throw new InvalidRequestDataException("email is not a valid address");
        }
        if (name.isEmpty() || name.length() > MAX_NAME_LENGTH) {
            throw new InvalidRequestDataException("displayName must have 1 to " + MAX_NAME_LENGTH + " characters");
        }
        Optional<UserAccount> earlier = find(actor, idempotencyKey);
        if (earlier.isPresent()) {
            return new Invited(earlier.get(), true);
        }
        // Checked before the e-mail goes out, and again with the plan row locked where the person is stored (ADR 0156).
        transaction.executeWithoutResult(status -> plans.requireRoomFor(LimitedResource.USERS, 1));

        UUID accountId = provider.invite(email);
        try {
            UserAccount created = transaction.execute(status -> {
                plans.requireRoomFor(LimitedResource.USERS, 1);
                jdbc.update("""
                        INSERT INTO app_user (id, tenant_id, display_name, role, idp_subject)
                        VALUES (?, ?, ?, ?, ?)
                        """, idempotencyKey, actor.tenantId(), name, role.value(), accountId.toString());
                jdbc.update("INSERT INTO auth_identity (auth_user_id, tenant_id, app_user_id) VALUES (?, ?, ?)",
                        accountId, actor.tenantId(), idempotencyKey);
                auditLog.record(new AuditEntry(actor.id(), "user.invited", "app_user", idempotencyKey, null,
                        "{\"role\": \"" + role.value() + "\"}"));
                return new UserAccount(idempotencyKey, name, role.value(), null, true, true, false);
            });
            return new Invited(created, false);
        } catch (RuntimeException failure) {
            deleteQuietly(accountId);
            throw failure;
        }
    }

    /**
     * Deactivates a person of the business of the caller: the user can no longer act, the link of its account is
     * removed (the token hook then refuses it a token, ADR 0118) and the account is deleted, which ends its sessions.
     *
     * @param actor  the owner who deactivates
     * @param userId the person
     * @throws UserNotFoundException       if the person is not in the business of the caller
     * @throws InvalidRequestDataException if the owner tries to deactivate themself
     * @throws LastOwnerException          if it would leave the business without an active owner
     */
    public void deactivate(AppUser actor, UUID userId) {
        if (actor.id().equals(userId)) {
            throw new InvalidRequestDataException("You cannot deactivate yourself");
        }
        Optional<UUID> accountId = transaction.execute(status -> {
            // The row lock serializes two deactivations, so both cannot remove the last two owners.
            Role role = jdbc.query("SELECT role FROM app_user WHERE id = ? AND active FOR UPDATE",
                            (rs, row) -> Role.fromValue(rs.getString("role")).orElseThrow(), userId)
                    .stream().findFirst().orElseThrow(() -> new UserNotFoundException(userId));
            if (role == Role.OWNER && otherActiveOwners(userId) == 0) {
                throw new LastOwnerException();
            }
            jdbc.update("UPDATE app_user SET active = false, updated_at = now() WHERE id = ?", userId);
            Optional<UUID> account = jdbc.query("DELETE FROM auth_identity WHERE app_user_id = ? RETURNING auth_user_id",
                    (rs, row) -> rs.getObject("auth_user_id", UUID.class), userId).stream().findFirst();
            auditLog.record(new AuditEntry(actor.id(), "user.deactivated", "app_user", userId,
                    "{\"active\": true}", "{\"active\": false}"));
            return account;
        });
        // After the commit: without the link the hook already refuses new tokens, so a failure here is only logged.
        accountId.ifPresent(this::deleteQuietly);
    }

    private Optional<UserAccount> find(AppUser actor, UUID userId) {
        return list(actor).stream().filter(user -> user.id().equals(userId)).findFirst();
    }

    private int otherActiveOwners(UUID userId) {
        Integer count = jdbc.queryForObject(
                "SELECT count(*) FROM app_user WHERE role = 'owner' AND active AND id <> ?", Integer.class, userId);
        return count == null ? 0 : count;
    }

    private void deleteQuietly(UUID accountId) {
        try {
            provider.delete(accountId);
        } catch (RuntimeException failure) {
            LOG.warn("Deleting account {} in the identity provider failed: {}", accountId, failure.getClass().getSimpleName());
        }
    }
}
