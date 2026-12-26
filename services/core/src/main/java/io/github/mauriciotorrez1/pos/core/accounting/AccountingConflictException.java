package io.github.mauriciotorrez1.pos.core.accounting;

/** The request clashes with what is already stored, such as a taken account number or an entry already reversed. */
public class AccountingConflictException extends RuntimeException {

    private static final long serialVersionUID = 1L;

    private final String code;

    /**
     * Creates the exception.
     *
     * @param code    a stable code for the panel, such as {@code number_taken}
     * @param message what happened, for the owner
     */
    public AccountingConflictException(String code, String message) {
        super(message);
        this.code = code;
    }

    /**
     * Returns the stable code of the conflict.
     *
     * @return the code
     */
    public String code() {
        return code;
    }
}
