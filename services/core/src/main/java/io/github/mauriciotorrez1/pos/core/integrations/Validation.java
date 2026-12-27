package io.github.mauriciotorrez1.pos.core.integrations;

import java.util.UUID;

/** The small checks shared by the API keys and the webhooks. */
final class Validation {

    private Validation() {
    }

    /**
     * Checks that a client id is a UUIDv7, the idempotency key of every creation (ADR 0034).
     *
     * @param id   the id received
     * @param name the field, for the message
     * @throws InvalidIntegrationRequestException if it is missing or not a version 7 UUID
     */
    static void requireUuidV7(UUID id, String name) {
        if (id == null || id.version() != 7) {
            throw new InvalidIntegrationRequestException(name + " must be a UUIDv7 chosen by the client");
        }
    }

    /**
     * Trims a name and checks its length.
     *
     * @param name the name received
     * @param max  the most characters allowed
     * @return the trimmed name
     * @throws InvalidIntegrationRequestException if it is blank or too long
     */
    static String name(String name, int max) {
        String clean = name == null ? "" : name.strip();
        if (clean.isEmpty() || clean.length() > max) {
            throw new InvalidIntegrationRequestException("name must have from 1 to " + max + " characters");
        }
        return clean;
    }
}
