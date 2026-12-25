package io.github.mauriciotorrez1.pos.core.identity;

/** A custom role could not be created, changed, removed or given (F4-07, ADR 0142). Nothing changed. */
public class StaffRoleException extends RuntimeException {

    /** Why the request was refused; the API answers with the status and the code of each reason. */
    public enum Reason {
        /** The id of a new role is not a UUIDv7. */
        INVALID_ID(422, "invalid_id"),
        /** The name is empty or longer than {@link StaffRoleService#MAX_NAME_LENGTH}. */
        INVALID_NAME(422, "invalid_name"),
        /** The base is not {@code manager} or {@code cashier}. */
        INVALID_BASE_ROLE(422, "invalid_base_role"),
        /** A permission id that the core does not know. */
        UNKNOWN_PERMISSION(422, "unknown_permission"),
        /** A permission that only an owner may hold, such as managing roles or promotions. */
        OWNER_ONLY_PERMISSION(422, "owner_only_permission"),
        /** No role with that id in the business. */
        NOT_FOUND(404, "role_not_found"),
        /** Another role of the business already has that name. */
        NAME_TAKEN(409, "role_name_taken"),
        /** The id was already used for a different role. */
        ID_REUSED(409, "role_id_reused"),
        /** People still have the role, so it cannot be removed. */
        IN_USE(409, "role_in_use");

        private final int status;
        private final String code;

        Reason(int status, String code) {
            this.status = status;
            this.code = code;
        }

        /**
         * Returns the HTTP status of the answer.
         *
         * @return 404, 409 or 422
         */
        public int status() {
            return status;
        }

        /**
         * Returns the stable code the panel reads to pick its message.
         *
         * @return a lowercase code with underscores
         */
        public String code() {
            return code;
        }
    }

    private final Reason reason;

    /**
     * Creates the exception.
     *
     * @param reason  why the request was refused
     * @param message what to tell a developer, in English
     */
    public StaffRoleException(Reason reason, String message) {
        super(message);
        this.reason = reason;
    }

    /**
     * Returns why the request was refused.
     *
     * @return the reason
     */
    public Reason reason() {
        return reason;
    }
}
