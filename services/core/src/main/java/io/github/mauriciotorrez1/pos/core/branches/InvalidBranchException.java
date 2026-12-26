package io.github.mauriciotorrez1.pos.core.branches;

/** A branch, a range of days or a filter that is not valid; the message says why and is safe to show. */
public class InvalidBranchException extends RuntimeException {

    private static final long serialVersionUID = 1L;

    /**
     * Creates the exception.
     *
     * @param message why, in English
     */
    public InvalidBranchException(String message) {
        super(message);
    }
}
