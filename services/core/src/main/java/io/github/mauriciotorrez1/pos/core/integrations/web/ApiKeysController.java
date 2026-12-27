package io.github.mauriciotorrez1.pos.core.integrations.web;

import io.github.mauriciotorrez1.pos.core.integrations.ApiKeyView;
import io.github.mauriciotorrez1.pos.core.integrations.ApiKeys;
import io.github.mauriciotorrez1.pos.core.integrations.InvalidIntegrationRequestException;
import io.github.mauriciotorrez1.pos.core.integrations.IssuedApiKey;
import java.util.List;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;

/**
 * {@code /api-keys}: the owner creates, lists and revokes the API keys of the business (F4-10, ADR 0157). The key is in
 * the answer of its creation only; the list shows its prefix.
 */
@RestController
class ApiKeysController {

    private final ApiKeys keys;
    private final Actors actors;

    ApiKeysController(ApiKeys keys, Actors actors) {
        this.keys = keys;
        this.actors = actors;
    }

    /**
     * Lists the keys, the newest first.
     *
     * @return the keys, revoked ones included
     */
    @GetMapping("/api-keys")
    List<ApiKeyView> list() {
        return keys.list();
    }

    /**
     * Creates a key.
     *
     * @param request its client id, name and scopes
     * @param jwt     the token of the owner
     * @return 201 with the key and its secret, or 200 without the secret when the id was already used for it
     */
    @PostMapping(path = "/api-keys", consumes = MediaType.APPLICATION_JSON_VALUE)
    ResponseEntity<IssuedApiKey> create(@RequestBody CreateKeyRequest request, @AuthenticationPrincipal Jwt jwt) {
        if (request == null) {
            throw new InvalidIntegrationRequestException("The body must hold the id, the name and the scopes");
        }
        IssuedApiKey issued = keys.create(actors.of(jwt), request.id(), request.name(), request.scopes());
        return ResponseEntity.status(issued.replayed() ? HttpStatus.OK : HttpStatus.CREATED).body(issued);
    }

    /**
     * Revokes a key.
     *
     * @param id  the key
     * @param jwt the token of the owner
     * @return the key after the change
     */
    @PostMapping("/api-keys/{id}/revoke")
    ApiKeyView revoke(@PathVariable UUID id, @AuthenticationPrincipal Jwt jwt) {
        return keys.revoke(actors.of(jwt), id);
    }

    /**
     * The body of a new key.
     *
     * @param id     a UUIDv7 chosen by the panel, the idempotency key
     * @param name   what the owner calls it
     * @param scopes the ids of what it may read
     */
    record CreateKeyRequest(UUID id, String name, List<String> scopes) {
    }
}
