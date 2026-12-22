package io.github.mauriciotorrez1.pos.core.identity;

/** The e-mail address already has an account of the panel. */
public class AccountAlreadyExistsException extends RuntimeException {

    /** Creates the exception. Its message never includes an address or a key. */
    public AccountAlreadyExistsException() {
        super("An account with that e-mail already exists");
    }
}
