package io.github.mauriciotorrez1.pos.core.promotions;

import java.util.Objects;

/** A coupon definition that cannot be used, with the shared code that says why. */
public class CouponException extends RuntimeException {

    private final CouponErrorCode code;

    /**
     * Creates the exception.
     *
     * @param code    the reason, as the shared cases name it
     * @param message a description for logs and for the API
     */
    public CouponException(CouponErrorCode code, String message) {
        super(message);
        this.code = Objects.requireNonNull(code, "code");
    }

    /**
     * Returns why it was refused.
     *
     * @return the code
     */
    public CouponErrorCode code() {
        return code;
    }
}
