package io.github.mauriciotorrez1.pos.core.repairs;

/** Why the public status page of a repair refused a request (F2-24, ADR 0137). */
final class RepairStatusFailures {

    private RepairStatusFailures() {
    }

    /** No order has that folio and phone; it never says which of the two was wrong. */
    static class RepairNotFoundException extends RuntimeException {

        RepairNotFoundException() {
            super("No repair order has that folio and phone");
        }
    }

    /** The folio failed too often, or the page received too many lookups. */
    static class TooManyAttemptsException extends RuntimeException {

        TooManyAttemptsException() {
            super("Too many repair status lookups");
        }
    }

    /** The bot challenge was missing, wrong, spent or expired. */
    static class ChallengeFailedException extends RuntimeException {

        ChallengeFailedException() {
            super("The bot challenge failed");
        }
    }
}
