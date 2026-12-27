package io.github.mauriciotorrez1.pos.core.onboarding;

/** The public sign-up refused a request; the reason says which answer the caller gets. */
public class SignupRefusedException extends RuntimeException {

    /** Why the sign-up was refused, with its HTTP status and the code the panel translates. */
    public enum Reason {
        /** A field is missing or malformed. */
        INVALID_REQUEST(400, "invalid_request"),
        /** The bot challenge failed or expired. */
        CHALLENGE_FAILED(403, "challenge_failed"),
        /** Another business already has the slug. */
        SLUG_TAKEN(409, "slug_taken"),
        /** The idempotency key was used before for another slug. */
        IDEMPOTENCY_CONFLICT(409, "idempotency_conflict"),
        /** Too many sign-ups in total or for the address. */
        TOO_MANY_ATTEMPTS(429, "too_many_attempts");

        private final int status;
        private final String code;

        Reason(int status, String code) {
            this.status = status;
            this.code = code;
        }

        /** @return the HTTP status of the answer */
        public int status() {
            return status;
        }

        /** @return the code of the answer */
        public String code() {
            return code;
        }
    }

    private final Reason reason;

    /**
     * Creates the exception.
     *
     * @param reason why
     * @param detail a fixed English text; it never echoes what the visitor typed
     */
    public SignupRefusedException(Reason reason, String detail) {
        super(detail);
        this.reason = reason;
    }

    /** @return why the sign-up was refused */
    public Reason reason() {
        return reason;
    }
}
