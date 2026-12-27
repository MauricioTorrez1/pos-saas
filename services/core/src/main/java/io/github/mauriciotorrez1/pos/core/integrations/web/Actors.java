package io.github.mauriciotorrez1.pos.core.integrations.web;

import io.github.mauriciotorrez1.pos.core.identity.UserDirectory;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.stereotype.Component;
import org.springframework.web.server.ResponseStatusException;

/** Finds the user row of the owner who calls, for the audit entries. */
@Component
class Actors {

    private final UserDirectory directory;

    Actors(UserDirectory directory) {
        this.directory = directory;
    }

    UUID of(Jwt jwt) {
        return directory.findActiveBySubject(jwt.getSubject()).orElseThrow(() -> new ResponseStatusException(HttpStatus.FORBIDDEN)).id();
    }
}
