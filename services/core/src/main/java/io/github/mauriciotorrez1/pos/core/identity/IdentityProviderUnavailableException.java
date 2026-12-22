package io.github.mauriciotorrez1.pos.core.identity;

/** The identity provider failed or did not answer. */
public class IdentityProviderUnavailableException extends RuntimeException {

    /** Creates the exception. Its message never includes an address or a key. */
    public IdentityProviderUnavailableException() {
        super("The identity provider did not answer");
    }
}
