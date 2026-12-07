package io.github.mauriciotorrez1.pos.core.invoicing;

/** Why the public self-invoicing portal refused a request (ADR 0091). None of them carries fiscal data. */
public final class SelfInvoiceFailures {

    private SelfInvoiceFailures() {
    }

    /**
     * No sale has that code and that total. The same answer covers an unknown code and a wrong total, so a caller
     * cannot learn which codes exist.
     */
    public static class TicketNotFoundException extends RuntimeException {

        TicketNotFoundException() {
            super("No ticket with that code and total");
        }
    }

    /** The code was tried with wrong totals too many times, or the portal is receiving too many requests. */
    public static class TooManyAttemptsException extends RuntimeException {

        TooManyAttemptsException() {
            super("Too many self-invoicing attempts");
        }
    }

    /** The bot challenge is missing, expired, used or not solved. */
    public static class ChallengeFailedException extends RuntimeException {

        ChallengeFailedException() {
            super("The bot challenge failed");
        }
    }

    /** The ticket exists but cannot be invoiced from the portal. */
    public static class NotSelfInvoiceableException extends RuntimeException {

        private final SelfInvoiceTicket.State state;

        NotSelfInvoiceableException(SelfInvoiceTicket.State state) {
            super("The ticket cannot be self-invoiced: " + state);
            this.state = state;
        }

        /**
         * Returns why the ticket cannot be invoiced.
         *
         * @return the state of the ticket
         */
        public SelfInvoiceTicket.State state() {
            return state;
        }
    }

    /** The download link is not the core's, or it expired. */
    public static class InvalidLinkException extends RuntimeException {

        InvalidLinkException() {
            super("The download link is not valid");
        }
    }
}
