package io.github.mauriciotorrez1.pos.core.integrations;

import java.util.UUID;

/** An API key, webhook, product or sale does not exist in the business; the core answers 404. */
public class IntegrationNotFoundException extends RuntimeException {

    private static final long serialVersionUID = 1L;

    /**
     * Creates the exception.
     *
     * @param kind what was looked for, such as {@code webhook}
     * @param id   its id
     */
    public IntegrationNotFoundException(String kind, UUID id) {
        super("No " + kind + " " + id + " in this business");
    }
}
