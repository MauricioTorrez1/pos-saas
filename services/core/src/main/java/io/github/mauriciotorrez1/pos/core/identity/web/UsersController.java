package io.github.mauriciotorrez1.pos.core.identity.web;

import io.github.mauriciotorrez1.pos.core.identity.AppUser;
import io.github.mauriciotorrez1.pos.core.identity.InvalidRequestDataException;
import io.github.mauriciotorrez1.pos.core.identity.PinCheck;
import io.github.mauriciotorrez1.pos.core.identity.PinService;
import io.github.mauriciotorrez1.pos.core.identity.Role;
import io.github.mauriciotorrez1.pos.core.identity.UserAccountService;
import io.github.mauriciotorrez1.pos.core.identity.UserRoleService;
import java.net.URI;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

/** Roles and PINs of the users of a business. Who may call each endpoint is decided by the permission matrix (ADR 0042). */
@RestController
@RequestMapping("/users")
class UsersController {

    private final CurrentActor currentActor;
    private final UserRoleService roles;
    private final PinService pins;
    private final UserAccountService accounts;

    UsersController(CurrentActor currentActor, UserRoleService roles, PinService pins, UserAccountService accounts) {
        this.currentActor = currentActor;
        this.roles = roles;
        this.pins = pins;
        this.accounts = accounts;
    }

    /**
     * Lists the people of the business of the caller.
     *
     * @param jwt the token of the caller
     * @return the people, the active ones first
     */
    @GetMapping
    List<UserAccountService.UserAccount> list(@AuthenticationPrincipal Jwt jwt) {
        return accounts.list(currentActor.of(jwt));
    }

    /**
     * Invites a person into the business of the caller (AUTH-05). The business is never read from the body: it is the
     * one of the token. Repeating the same {@code Idempotency-Key} returns the person of the first call with 200.
     *
     * @param key     a UUIDv7 chosen by the panel; it becomes the id of the person
     * @param request the address, the name and the role
     * @param jwt     the token of the caller
     * @return 201 with the person, or 200 if the key was already used
     */
    @PostMapping("/invitations")
    ResponseEntity<UserAccountService.UserAccount> invite(@RequestHeader(name = "Idempotency-Key", required = false) String key,
                                                          @RequestBody UserAccountService.Invitation request,
                                                          @AuthenticationPrincipal Jwt jwt) {
        UserAccountService.Invited invited = accounts.invite(currentActor.of(jwt), uuidOf(key), request);
        if (invited.replayed()) {
            return ResponseEntity.ok(invited.user());
        }
        return ResponseEntity.created(URI.create("/users/" + invited.user().id())).body(invited.user());
    }

    /**
     * Deactivates a person of the business of the caller and deletes its panel account (AUTH-05).
     *
     * @param id  the person
     * @param jwt the token of the caller
     */
    @PostMapping("/{id}/deactivate")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void deactivate(@PathVariable UUID id, @AuthenticationPrincipal Jwt jwt) {
        accounts.deactivate(currentActor.of(jwt), id);
    }

    private static UUID uuidOf(String key) {
        try {
            return key == null ? null : UUID.fromString(key.strip());
        } catch (IllegalArgumentException e) {
            throw new InvalidRequestDataException("Idempotency-Key must be a UUIDv7");
        }
    }

    /**
     * Gives a user a new role.
     *
     * @param id      the user whose role changes
     * @param request the new role
     * @param jwt     the token of the caller
     * @return the role before and after the change
     */
    @PutMapping("/{id}/role")
    RoleChange changeRole(@PathVariable UUID id, @RequestBody ChangeRoleRequest request, @AuthenticationPrincipal Jwt jwt) {
        AppUser actor = currentActor.of(jwt);
        if (request != null && request.roleId() != null) {
            UserRoleService.Assignment previous = roles.assignCustomRole(actor.id(), id, request.roleId());
            return RoleChange.of(id, previous, roles.current(id));
        }
        Role newRole = Role.fromValue(request == null ? null : request.role())
                .orElseThrow(() -> new InvalidRequestDataException("role must be owner, manager or cashier, or roleId a custom role"));
        UserRoleService.Assignment previous = roles.changeRole(actor.id(), id, newRole);
        return RoleChange.of(id, previous, UserRoleService.Assignment.builtIn(newRole));
    }

    /**
     * Sets or replaces the PIN of a user. The PIN is hashed with Argon2id and never returned or logged.
     *
     * @param id      the user whose PIN is set
     * @param request the new PIN
     * @param jwt     the token of the caller
     */
    @PutMapping("/{id}/pin")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    void setPin(@PathVariable UUID id, @RequestBody PinRequest request, @AuthenticationPrincipal Jwt jwt) {
        pins.setPin(currentActor.of(jwt), id, request.pin());
    }

    /**
     * Checks a PIN. A wrong PIN is a normal answer ({@code valid: false}), not an error; a locked PIN is 423.
     *
     * @param id      the user whose PIN is checked
     * @param request the PIN to check
     * @param jwt     the token of the caller
     * @return 200 with the result, 423 while locked, or 404 when the user has no PIN
     */
    @PostMapping("/{id}/pin/verify")
    ResponseEntity<Map<String, Object>> verifyPin(@PathVariable UUID id, @RequestBody PinRequest request,
                                                  @AuthenticationPrincipal Jwt jwt) {
        PinCheck result = pins.verifyPin(currentActor.of(jwt), id, request.pin());
        return switch (result) {
            case PinCheck.Valid valid -> ResponseEntity.ok(Map.of("valid", true));
            case PinCheck.Invalid invalid -> ResponseEntity.ok(Map.of("valid", false, "attemptsLeft", invalid.attemptsLeft()));
            case PinCheck.Locked locked -> {
                long seconds = Math.max(1, locked.retryAfter().toSeconds());
                yield ResponseEntity.status(HttpStatus.LOCKED).header(HttpHeaders.RETRY_AFTER, Long.toString(seconds))
                        .body(Map.of("error", "pin_locked", "retryAfterSeconds", seconds));
            }
            case PinCheck.NotSet notSet -> ResponseEntity.status(HttpStatus.NOT_FOUND).body(Map.of("error", "pin_not_set"));
        };
    }

    /**
     * Body of {@code PUT /users/{id}/role}.
     *
     * @param role   one of {@code owner}, {@code manager} or {@code cashier}; ignored when {@code roleId} is sent
     * @param roleId a custom role of the business (ADR 0142)
     */
    record ChangeRoleRequest(String role, UUID roleId) {
    }

    /**
     * Answer of {@code PUT /users/{id}/role}.
     *
     * @param userId               the user that changed
     * @param previous             the built-in role before the change (the base of a custom role)
     * @param previousCustomRoleId the custom role before the change, or null
     * @param role                 the built-in role now (the base of a custom role)
     * @param customRoleId         the custom role now, or null
     */
    record RoleChange(UUID userId, String previous, UUID previousCustomRoleId, String role, UUID customRoleId) {

        static RoleChange of(UUID userId, UserRoleService.Assignment before, UserRoleService.Assignment after) {
            return new RoleChange(userId, before.role().value(), before.customRoleId(), after.role().value(),
                    after.customRoleId());
        }
    }

    /**
     * Body of the PIN endpoints. It hides the PIN from {@code toString}, so a log line or a stack
     * trace that prints the request cannot leak it.
     *
     * @param pin 4 to 8 digits
     */
    record PinRequest(String pin) {

        @Override
        public String toString() {
            return "PinRequest[pin=<redacted>]";
        }
    }
}
