package io.github.mauriciotorrez1.pos.core.dining;

import java.util.UUID;

/** The business has no such table, station or branch. */
public class UnknownDiningEntityException extends RuntimeException {

    /**
     * @param kind what was looked for, such as {@code table}
     * @param id   its id
     */
    public UnknownDiningEntityException(String kind, UUID id) {
        super("No " + kind + " " + id);
    }
}
