package io.github.mauriciotorrez1.pos.core.promotions;

import java.util.Objects;

/** A promotion rule or an evaluation that cannot be used, with the shared code that says why. */
public class PromotionException extends RuntimeException {

    private final PromotionErrorCode code;

    /**
     * Creates the exception.
     *
     * @param code    the reason, as the shared cases name it
     * @param message a description for logs and for the API
     */
    public PromotionException(PromotionErrorCode code, String message) {
        super(message);
        this.code = Objects.requireNonNull(code, "code");
    }

    /**
     * Returns why it was refused.
     *
     * @return the code
     */
    public PromotionErrorCode code() {
        return code;
    }
}
