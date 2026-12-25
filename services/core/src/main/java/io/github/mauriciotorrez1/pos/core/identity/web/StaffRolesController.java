package io.github.mauriciotorrez1.pos.core.identity.web;

import io.github.mauriciotorrez1.pos.core.identity.Role;
import io.github.mauriciotorrez1.pos.core.identity.StaffRoleException;
import io.github.mauriciotorrez1.pos.core.identity.StaffRoleService;
import io.github.mauriciotorrez1.pos.core.identity.StaffRoleService.Draft;
import io.github.mauriciotorrez1.pos.core.identity.StaffRoleService.StaffRole;
import io.github.mauriciotorrez1.pos.security.Permission;
import java.util.Arrays;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ProblemDetail;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;

/**
 * {@code /roles}: the roles of the business (F4-07, ADR 0142). The three built-in roles are read-only templates the
 * owner may copy; the custom roles are the owner's own. Only the owner calls these endpoints ({@code role.manage}),
 * and people get a role through {@code PUT /users/{id}/role}.
 */
@RestController
class StaffRolesController {

    private final StaffRoleService roles;
    private final CurrentActor currentActor;

    StaffRolesController(StaffRoleService roles, CurrentActor currentActor) {
        this.roles = roles;
        this.currentActor = currentActor;
    }

    /**
     * Lists the templates, the custom roles and the permissions a custom role may hold.
     *
     * @return everything the roles screen shows
     */
    @GetMapping("/roles")
    RolesView list() {
        List<TemplateView> templates = Arrays.stream(Role.values())
                .map(role -> new TemplateView(role.value(), role != Role.OWNER, ids(Permission.of(role)))).toList();
        List<PermissionView> catalog = Arrays.stream(Permission.values())
                .map(permission -> new PermissionView(permission.id(), permission.ownerOnly())).toList();
        return new RolesView(templates, roles.list().stream().map(RoleView::of).toList(), catalog);
    }

    /**
     * Creates a custom role. The client chooses its UUIDv7, which makes a repeated request return the same role.
     *
     * @param request the id and what the role is
     * @param jwt     the token of the caller
     * @return 201 with the role, or 200 when the same request had already created it
     */
    @PostMapping(path = "/roles", consumes = MediaType.APPLICATION_JSON_VALUE)
    ResponseEntity<RoleView> create(@RequestBody RoleRequest request, @AuthenticationPrincipal Jwt jwt) {
        RoleRequest body = request == null ? RoleRequest.EMPTY : request;
        StaffRoleService.Creation creation = roles.create(currentActor.of(jwt).id(), body.id(), body.draft());
        return ResponseEntity.status(creation.created() ? HttpStatus.CREATED : HttpStatus.OK).body(RoleView.of(creation.role()));
    }

    /**
     * Changes a custom role. Its people get the new permissions on their next request.
     *
     * @param id      the role
     * @param request what the role is now; the id of the body is ignored
     * @param jwt     the token of the caller
     * @return the role as stored
     */
    @PutMapping(path = "/roles/{id}", consumes = MediaType.APPLICATION_JSON_VALUE)
    RoleView update(@PathVariable UUID id, @RequestBody RoleRequest request, @AuthenticationPrincipal Jwt jwt) {
        RoleRequest body = request == null ? RoleRequest.EMPTY : request;
        return RoleView.of(roles.update(currentActor.of(jwt).id(), id, body.draft()));
    }

    /**
     * Removes a custom role that nobody has.
     *
     * @param id  the role
     * @param jwt the token of the caller
     * @return 204
     */
    @DeleteMapping("/roles/{id}")
    ResponseEntity<Void> remove(@PathVariable UUID id, @AuthenticationPrincipal Jwt jwt) {
        roles.remove(currentActor.of(jwt).id(), id);
        return ResponseEntity.noContent().build();
    }

    @ExceptionHandler(StaffRoleException.class)
    ResponseEntity<ProblemDetail> refused(StaffRoleException refused) {
        HttpStatus status = HttpStatus.valueOf(refused.reason().status());
        ProblemDetail problem = ProblemDetail.forStatusAndDetail(status, refused.getMessage() + ". Nothing changed.");
        problem.setProperty("error", refused.reason().code());
        return ResponseEntity.status(status).body(problem);
    }

    private static List<String> ids(Set<Permission> permissions) {
        return permissions.stream().map(Permission::id).toList();
    }

    /**
     * The body of a creation or a change.
     *
     * @param id          a UUIDv7 chosen by the client (creation only)
     * @param name        the name people see
     * @param baseRole    {@code manager} or {@code cashier}
     * @param permissions the ids of the permissions
     */
    record RoleRequest(UUID id, String name, String baseRole, List<String> permissions) {

        static final RoleRequest EMPTY = new RoleRequest(null, null, null, null);

        Draft draft() {
            return new Draft(name, baseRole, permissions);
        }
    }

    /**
     * What {@code GET /roles} answers.
     *
     * @param templates   the built-in roles
     * @param roles       the custom roles of the business, by name
     * @param permissions every permission, in the order of the catalog
     */
    record RolesView(List<TemplateView> templates, List<RoleView> roles, List<PermissionView> permissions) {
    }

    /**
     * A built-in role, read-only.
     *
     * @param key         {@code owner}, {@code manager} or {@code cashier}
     * @param copyable    whether a custom role may start from it (not the owner: its permissions are owner-only)
     * @param permissions what it allows
     */
    record TemplateView(String key, boolean copyable, List<String> permissions) {
    }

    /**
     * A custom role.
     *
     * @param id          its id
     * @param name        its name
     * @param baseRole    its base
     * @param permissions what it allows
     * @param people      how many active people have it
     */
    record RoleView(UUID id, String name, String baseRole, List<String> permissions, int people) {

        static RoleView of(StaffRole role) {
            return new RoleView(role.id(), role.name(), role.baseRole().value(), ids(role.permissions()), role.people());
        }
    }

    /**
     * One permission of the catalog.
     *
     * @param id        its stable id
     * @param ownerOnly whether only an owner may hold it, so no custom role can
     */
    record PermissionView(String id, boolean ownerOnly) {
    }
}
