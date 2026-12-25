package io.github.mauriciotorrez1.pos.core.identity;

import io.github.mauriciotorrez1.pos.security.Permission;
import java.util.EnumSet;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * Looks users up. Every query runs in a transaction pinned to the tenant of the request (ADR 0035),
 * so a user of another business is never found.
 */
@Service
public class UserDirectory {

    private final JdbcTemplate jdbc;

    UserDirectory(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    /**
     * Finds the active user that an identity provider token belongs to.
     *
     * @param subject the {@code sub} claim of the token
     * @return the user, or empty when there is none in the current business or it is deactivated
     */
    @Transactional(readOnly = true)
    public Optional<AppUser> findActiveBySubject(String subject) {
        return jdbc.query("""
                        SELECT id, tenant_id, role, custom_role_id FROM app_user
                        WHERE idp_subject = ? AND active
                        """,
                (rs, row) -> new Found(rs.getObject("id", UUID.class), rs.getObject("tenant_id", UUID.class),
                        Role.fromValue(rs.getString("role")).orElseThrow(), rs.getObject("custom_role_id", UUID.class)),
                subject).stream().findFirst().map(this::withPermissions);
    }

    private AppUser withPermissions(Found found) {
        if (found.customRoleId() == null) {
            return new AppUser(found.id(), found.tenantId(), found.role());
        }
        return new AppUser(found.id(), found.tenantId(), found.role(), found.customRoleId(),
                customPermissions(found.customRoleId()));
    }

    /**
     * Reads the permissions of a custom role. An id that this version does not know is skipped, and an owner-only one
     * is dropped even if a row says otherwise: the guardrail holds on read as well as on write (ADR 0142).
     */
    private Set<Permission> customPermissions(UUID roleId) {
        Set<Permission> held = EnumSet.noneOf(Permission.class);
        jdbc.queryForList("SELECT permission FROM staff_role_permission WHERE role_id = ?", String.class, roleId)
                .forEach(id -> Permission.fromId(id).filter(permission -> !permission.ownerOnly()).ifPresent(held::add));
        return held;
    }

    private record Found(UUID id, UUID tenantId, Role role, UUID customRoleId) {
    }
}
