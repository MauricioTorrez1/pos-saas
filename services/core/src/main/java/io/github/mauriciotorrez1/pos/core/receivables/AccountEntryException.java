package io.github.mauriciotorrez1.pos.core.receivables;

/** A movement of an account breaks a rule of the ledger, such as a charge without its customer. */
public class AccountEntryException extends RuntimeException {

    /**
     * @param message what is wrong
     */
    public AccountEntryException(String message) {
        super(message);
    }
}
