package io.github.mauriciotorrez1.pos.core.accounting;

/** A request to the accounting module is malformed or breaks a rule; nothing was changed. */
public class AccountingRequestException extends RuntimeException {

    private static final long serialVersionUID = 1L;

    /**
     * Creates the exception.
     *
     * @param message what is wrong, for the owner
     */
    public AccountingRequestException(String message) {
        super(message);
    }
}
