package io.github.mauriciotorrez1.pos.core.integrations;

/** The id of a creation was already used for something else; the core answers 409. */
public class IntegrationConflictException extends RuntimeException {

    private static final long serialVersionUID = 1L;

    /**
     * Creates the exception.
     *
     * @param message what collided
     */
    public IntegrationConflictException(String message) {
        super(message);
    }
}
