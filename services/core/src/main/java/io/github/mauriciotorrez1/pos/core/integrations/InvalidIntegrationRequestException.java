package io.github.mauriciotorrez1.pos.core.integrations;

/** A request about API keys, webhooks or the public API breaks a rule; the core answers 422. */
public class InvalidIntegrationRequestException extends RuntimeException {

    private static final long serialVersionUID = 1L;

    /**
     * Creates the exception.
     *
     * @param message what is wrong, for the person or program that sent it
     */
    public InvalidIntegrationRequestException(String message) {
        super(message);
    }
}
