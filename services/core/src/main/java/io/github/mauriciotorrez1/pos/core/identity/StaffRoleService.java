package io.github.mauriciotorrez1.pos.core.identity;

import io.github.mauriciotorrez1.pos.core.identity.StaffRoleException.Reason;
import io.github.mauriciotorrez1.pos.core.reporting.AuditEntry;
import io.github.mauriciotorrez1.pos.core.reporting.AuditLog;
import io.github.mauriciotorrez1.pos.security.Permission;
import java.util.ArrayList;
import java.util.Collection;
import java.util.EnumSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ArrayNode;
import tools.jackson.databind.node.ObjectNode;

/**
 * The custom roles of a business (F4-07, ADR 0142): the owner names a role, bases it on the manager or the cashier and
 * picks its permissions. Every change is audited in the same transaction. The guardrails live here and not in the
 * panel: an owner-only permission is never stored, and a role that people still have is never removed.
 */
@Service
public class StaffRoleService {

    /** Upper limit of the name of a role, the same as the check of {@code staff_role.name}. */
    public static final int MAX_NAME_LENGTH = 60;

    private static final JsonMapper JSON = JsonMapper.builder().build();

    private final JdbcTemplate jdbc;
    private final AuditLog auditLog;

    StaffRoleService(JdbcTemplate jdbc, AuditLog auditLog) {
        this.jdbc = jdbc;
        this.auditLog = auditLog;
    }

    /**
     * What the owner asks a role to be.
     *
     * @param name        the name people see, such as «Cajero de fin de semana»
     * @param baseRole    {@code manager} or {@code cashier}: the rules that do not come from permissions
     * @param permissions the ids of the permissions, such as {@code product.read}
     */
    public record Draft(String name, String baseRole, Collection<String> permissions) {
    }

    /**
     * A custom role as it is stored.
     *
     * @param id          its id
     * @param name        its name
     * @param baseRole    its base
     * @param permissions what it allows
     * @param people      how many active people have it
     */
    public record StaffRole(UUID id, String name, Role baseRole, Set<Permission> permissions, int people) {
    }

    /**
     * The result of a creation.
     *
     * @param role    the role
     * @param created {@code false} when the same request had already created it
     */
    public record Creation(StaffRole role, boolean created) {
    }

    /**
     * Lists the custom roles of the business.
     *
     * @return the roles ordered by name
     */
    @Transactional(readOnly = true)
    public List<StaffRole> list() {
        List<UUID> ids = jdbc.queryForList("SELECT id FROM staff_role ORDER BY lower(name), id", UUID.class);
        List<StaffRole> roles = new ArrayList<>();
        ids.forEach(id -> find(id, false).ifPresent(roles::add));
        return roles;
    }

    /**
     * Creates a role. The client chooses its UUIDv7, so repeating the request returns the same role.
     *
     * @param actorId who creates it
     * @param id      a UUIDv7 chosen by the client, the idempotency key
     * @param draft   what the role is
     * @return the role, and whether it was created now
     * @throws StaffRoleException if the draft breaks a rule or the id was used for another role
     */
    @Transactional
    public Creation create(UUID actorId, UUID id, Draft draft) {
        if (id == null || id.version() != 7) {
            throw new StaffRoleException(Reason.INVALID_ID, "The id of a role is a UUIDv7 chosen by the client");
        }
        Checked checked = check(draft);
        Optional<StaffRole> earlier = find(id, true);
        if (earlier.isPresent()) {
            if (sameAs(earlier.get(), checked)) {
                return new Creation(earlier.get(), false);
            }
            throw new StaffRoleException(Reason.ID_REUSED, "The id was already used for a different role");
        }
        try {
            jdbc.update("""
                    INSERT INTO staff_role (id, name, base_role, created_by, updated_by) VALUES (?, ?, ?, ?, ?)""",
                    id, checked.name(), checked.baseRole().value(), actorId, actorId);
        } catch (DuplicateKeyException taken) {
            throw nameTaken();
        }
        writePermissions(id, checked.permissions());
        StaffRole created = find(id, false).orElseThrow();
        audit(actorId, "role.created", id, null, created);
        return new Creation(created, true);
    }

    /**
     * Changes a role. The people who have it get the new permissions on their next request, and a new base at once.
     *
     * @param actorId who changes it
     * @param id      the role
     * @param draft   what the role is now
     * @return the role as stored
     * @throws StaffRoleException if the role does not exist or the draft breaks a rule
     */
    @Transactional
    public StaffRole update(UUID actorId, UUID id, Draft draft) {
        Checked checked = check(draft);
        StaffRole before = find(id, true).orElseThrow(() -> notFound(id));
        if (sameAs(before, checked)) {
            return before;
        }
        try {
            jdbc.update("UPDATE staff_role SET name = ?, base_role = ?, updated_by = ?, updated_at = now() WHERE id = ?",
                    checked.name(), checked.baseRole().value(), actorId, id);
        } catch (DuplicateKeyException taken) {
            throw nameTaken();
        }
        // The base of a custom role is also the role of its people, which the register and the token read.
        jdbc.update("UPDATE app_user SET role = ?, updated_at = now() WHERE custom_role_id = ? AND role <> ?",
                checked.baseRole().value(), id, checked.baseRole().value());
        jdbc.update("DELETE FROM staff_role_permission WHERE role_id = ?", id);
        writePermissions(id, checked.permissions());
        StaffRole after = find(id, false).orElseThrow();
        audit(actorId, "role.updated", id, before, after);
        return after;
    }

    /**
     * Removes a role nobody has. Removing a role that is already gone answers the same.
     *
     * @param actorId who removes it
     * @param id      the role
     * @throws StaffRoleException if people still have the role, active or not
     */
    @Transactional
    public void remove(UUID actorId, UUID id) {
        Optional<StaffRole> before = find(id, true);
        if (before.isEmpty()) {
            return;
        }
        Integer holders = jdbc.queryForObject("SELECT count(*) FROM app_user WHERE custom_role_id = ?", Integer.class, id);
        if (holders != null && holders > 0) {
            throw new StaffRoleException(Reason.IN_USE, "People still have the role; give them another one first");
        }
        jdbc.update("DELETE FROM staff_role WHERE id = ?", id);
        audit(actorId, "role.removed", id, before.get(), null);
    }

    /**
     * Finds a role of the business, locking it against a concurrent change when asked.
     *
     * @param id        the role
     * @param forUpdate whether to lock the row until the transaction ends
     * @return the role, or empty when the business has none with that id
     */
    Optional<StaffRole> find(UUID id, boolean forUpdate) {
        String lock = forUpdate ? " FOR UPDATE" : "";
        List<Map<String, Object>> rows = jdbc.queryForList("SELECT name, base_role FROM staff_role WHERE id = ?" + lock, id);
        if (rows.isEmpty()) {
            return Optional.empty();
        }
        Set<Permission> permissions = EnumSet.noneOf(Permission.class);
        jdbc.queryForList("SELECT permission FROM staff_role_permission WHERE role_id = ?", String.class, id)
                .forEach(permission -> Permission.fromId(permission).ifPresent(permissions::add));
        Integer people = jdbc.queryForObject("SELECT count(*) FROM app_user WHERE custom_role_id = ? AND active",
                Integer.class, id);
        Role base = Role.fromValue((String) rows.get(0).get("base_role")).orElseThrow();
        return Optional.of(new StaffRole(id, (String) rows.get(0).get("name"), base, permissions,
                people == null ? 0 : people));
    }

    private void writePermissions(UUID roleId, Set<Permission> permissions) {
        jdbc.batchUpdate("INSERT INTO staff_role_permission (role_id, permission) VALUES (?, ?)",
                permissions.stream().map(permission -> new Object[] {roleId, permission.id()}).toList());
    }

    private static Checked check(Draft draft) {
        String name = draft == null || draft.name() == null ? "" : draft.name().strip();
        if (name.isEmpty() || name.length() > MAX_NAME_LENGTH) {
            throw new StaffRoleException(Reason.INVALID_NAME, "name must have 1 to " + MAX_NAME_LENGTH + " characters");
        }
        Role base = Role.fromValue(draft.baseRole()).filter(role -> role != Role.OWNER)
                .orElseThrow(() -> new StaffRoleException(Reason.INVALID_BASE_ROLE, "baseRole must be manager or cashier"));
        Set<Permission> permissions = EnumSet.noneOf(Permission.class);
        for (String id : draft.permissions() == null ? List.<String>of() : draft.permissions()) {
            Permission permission = Permission.fromId(id).orElseThrow(
                    () -> new StaffRoleException(Reason.UNKNOWN_PERMISSION, "Unknown permission " + id));
            if (permission.ownerOnly()) {
                throw new StaffRoleException(Reason.OWNER_ONLY_PERMISSION,
                        "Only an owner may hold " + permission.id() + "; a custom role cannot be given it");
            }
            permissions.add(permission);
        }
        return new Checked(name, base, permissions);
    }

    private static boolean sameAs(StaffRole stored, Checked checked) {
        return stored.name().equals(checked.name()) && stored.baseRole() == checked.baseRole()
                && stored.permissions().equals(checked.permissions());
    }

    private void audit(UUID actorId, String action, UUID id, StaffRole before, StaffRole after) {
        auditLog.record(new AuditEntry(actorId, action, "staff_role", id,
                before == null ? null : payload(before), after == null ? null : payload(after)));
    }

    private static String payload(StaffRole role) {
        ObjectNode payload = JSON.createObjectNode().put("name", role.name()).put("baseRole", role.baseRole().value());
        ArrayNode permissions = payload.putArray("permissions");
        role.permissions().forEach(permission -> permissions.add(permission.id()));
        return payload.toString();
    }

    private static StaffRoleException notFound(UUID id) {
        return new StaffRoleException(Reason.NOT_FOUND, "The business has no role " + id);
    }

    private static StaffRoleException nameTaken() {
        return new StaffRoleException(Reason.NAME_TAKEN, "Another role of the business already has that name");
    }

    private record Checked(String name, Role baseRole, Set<Permission> permissions) {
    }
}
