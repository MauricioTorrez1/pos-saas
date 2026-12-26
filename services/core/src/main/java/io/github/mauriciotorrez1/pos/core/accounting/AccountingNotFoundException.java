package io.github.mauriciotorrez1.pos.core.accounting;

/** The business has no such account or entry. */
public class AccountingNotFoundException extends RuntimeException {

    private static final long serialVersionUID = 1L;

    /**
     * Creates the exception.
     *
     * @param what the kind of record, such as {@code account}
     */
    public AccountingNotFoundException(String what) {
        super("The business has no such " + what);
    }
}
