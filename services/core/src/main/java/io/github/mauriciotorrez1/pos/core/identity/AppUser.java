package io.github.mauriciotorrez1.pos.core.identity;

import io.github.mauriciotorrez1.pos.security.Permission;
import java.util.Collections;
import java.util.EnumSet;
import java.util.Set;
import java.util.UUID;

/**
 * A person who can act inside a business.
 *
 * @param id           the id of the user
 * @param tenantId     the business of the user
 * @param role         the built-in role of the user, or the base of its custom role (ADR 0142)
 * @param customRoleId the custom role of the user, or {@code null} when it has a built-in role
 * @param permissions  what the user is allowed to do now: those of its custom role, or of its built-in role
 */
public record AppUser(UUID id, UUID tenantId, Role role, UUID customRoleId, Set<Permission> permissions) {

    /**
     * Copies the permissions, so the record cannot change after it is built.
     */
    public AppUser {
        Set<Permission> copy = EnumSet.noneOf(Permission.class);
        copy.addAll(permissions);
        permissions = Collections.unmodifiableSet(copy);
    }

    /**
     * Creates a user with a built-in role and the permissions of that role.
     *
     * @param id       the id of the user
     * @param tenantId the business of the user
     * @param role     the built-in role
     */
    public AppUser(UUID id, UUID tenantId, Role role) {
        this(id, tenantId, role, null, Permission.of(role));
    }

    /**
     * Tells whether the user holds a permission.
     *
     * @param permission the permission to check
     * @return {@code true} if the user may do it
     */
    public boolean can(Permission permission) {
        return permissions.contains(permission);
    }
}
