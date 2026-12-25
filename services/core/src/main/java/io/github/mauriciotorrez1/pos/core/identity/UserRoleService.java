package io.github.mauriciotorrez1.pos.core.identity;

import io.github.mauriciotorrez1.pos.core.identity.StaffRoleException.Reason;
import io.github.mauriciotorrez1.pos.core.reporting.AuditEntry;
import io.github.mauriciotorrez1.pos.core.reporting.AuditLog;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.util.Objects;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.json.JsonMapper;

/**
 * Gives a user a built-in role or a custom role of the business and leaves the audit entry in the same transaction
 * (RF-040, ADR 0038, ADR 0142).
 */
@Service
public class UserRoleService {

    private static final JsonMapper JSON = JsonMapper.builder().build();

    private final JdbcTemplate jdbc;
    private final AuditLog auditLog;

    UserRoleService(JdbcTemplate jdbc, AuditLog auditLog) {
        this.jdbc = jdbc;
        this.auditLog = auditLog;
    }

    /**
     * The role of a user: a built-in role, or a custom role with the built-in role it is based on.
     *
     * @param role         the built-in role, or the base of the custom role
     * @param customRoleId the custom role, or {@code null}
     */
    public record Assignment(Role role, UUID customRoleId) {

        /**
         * Builds the assignment of a built-in role.
         *
         * @param role the built-in role
         * @return the assignment
         */
        public static Assignment builtIn(Role role) {
            return new Assignment(role, null);
        }
    }

    /**
     * Gives a user a built-in role, and takes away its custom role if it had one. Nothing is written when the role
     * does not change.
     *
     * @param actorId the user who makes the change
     * @param userId  the user whose role changes
     * @param newRole the role to give
     * @return the role the user had before
     * @throws UserNotFoundException if the user does not exist in the current business
     * @throws LastOwnerException    if the change would leave the business without an active owner
     */
    @Transactional
    public Assignment changeRole(UUID actorId, UUID userId, Role newRole) {
        return assign(actorId, userId, Assignment.builtIn(newRole));
    }

    /**
     * Gives a user a custom role of the business. The user keeps the base of the role as its built-in role.
     *
     * @param actorId the user who makes the change
     * @param userId  the user whose role changes
     * @param roleId  the custom role to give
     * @return the role the user had before
     * @throws UserNotFoundException if the user does not exist in the current business
     * @throws StaffRoleException    if the business has no such role
     * @throws LastOwnerException    if the user is the last active owner
     */
    @Transactional
    public Assignment assignCustomRole(UUID actorId, UUID userId, UUID roleId) {
        // FOR SHARE keeps the role from being removed or rebased while it is being given.
        Role base = jdbc.query("SELECT base_role FROM staff_role WHERE id = ? FOR SHARE",
                        (rs, row) -> Role.fromValue(rs.getString("base_role")).orElseThrow(), roleId)
                .stream().findFirst()
                .orElseThrow(() -> new StaffRoleException(Reason.NOT_FOUND, "The business has no role " + roleId));
        return assign(actorId, userId, new Assignment(base, roleId));
    }

    /**
     * Reads the role a user has now.
     *
     * @param userId the user
     * @return its role
     * @throws UserNotFoundException if the user does not exist in the current business
     */
    @Transactional(readOnly = true)
    public Assignment current(UUID userId) {
        return jdbc.query("SELECT role, custom_role_id FROM app_user WHERE id = ?", UserRoleService::assignmentOf, userId)
                .stream().findFirst().orElseThrow(() -> new UserNotFoundException(userId));
    }

    private static Assignment assignmentOf(ResultSet rs, int row) throws SQLException {
        return new Assignment(Role.fromValue(rs.getString("role")).orElseThrow(), rs.getObject("custom_role_id", UUID.class));
    }

    private Assignment assign(UUID actorId, UUID userId, Assignment target) {
        // The row lock serializes two simultaneous changes, so both cannot demote the last two owners.
        Assignment current = jdbc.query("SELECT role, custom_role_id FROM app_user WHERE id = ? FOR UPDATE",
                        UserRoleService::assignmentOf, userId)
                .stream().findFirst().orElseThrow(() -> new UserNotFoundException(userId));
        if (current.role() == target.role() && Objects.equals(current.customRoleId(), target.customRoleId())) {
            return current;
        }
        if (current.role() == Role.OWNER && target.role() != Role.OWNER && otherActiveOwners(userId) == 0) {
            throw new LastOwnerException();
        }
        jdbc.update("UPDATE app_user SET role = ?, custom_role_id = ?, updated_at = now() WHERE id = ?",
                target.role().value(), target.customRoleId(), userId);
        auditLog.record(new AuditEntry(actorId, "user.role_changed", "app_user", userId, payload(current), payload(target)));
        return current;
    }

    private static String payload(Assignment assignment) {
        var node = JSON.createObjectNode().put("role", assignment.role().value());
        if (assignment.customRoleId() != null) {
            node.put("customRoleId", assignment.customRoleId().toString());
        }
        return node.toString();
    }

    private int otherActiveOwners(UUID userId) {
        Integer count = jdbc.queryForObject(
                "SELECT count(*) FROM app_user WHERE role = 'owner' AND active AND id <> ?", Integer.class, userId);
        return count == null ? 0 : count;
    }
}
