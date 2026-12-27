package io.github.mauriciotorrez1.pos.core.dining;

/** A module, table or station that the owner sent is not valid; nothing was saved. */
public class InvalidDiningException extends RuntimeException {

    /**
     * @param message what is wrong, for the owner
     */
    public InvalidDiningException(String message) {
        super(message);
    }
}
