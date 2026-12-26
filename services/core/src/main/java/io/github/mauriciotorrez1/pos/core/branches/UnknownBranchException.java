package io.github.mauriciotorrez1.pos.core.branches;

import java.util.UUID;

/** The business has no such branch, or no such transfer. */
public class UnknownBranchException extends RuntimeException {

    private static final long serialVersionUID = 1L;

    /**
     * Creates the exception.
     *
     * @param what what was not found, such as {@code branch}
     * @param id   its id
     */
    public UnknownBranchException(String what, UUID id) {
        super("The business has no " + what + " " + id);
    }
}
