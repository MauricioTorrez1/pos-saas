package io.github.mauriciotorrez1.pos.core.branches;

/** Another branch of the business already has the code. */
public class BranchCodeTakenException extends RuntimeException {

    private static final long serialVersionUID = 1L;

    /**
     * Creates the exception.
     *
     * @param code the code that is taken
     */
    public BranchCodeTakenException(String code) {
        super("Another branch already has the code " + code);
    }
}
