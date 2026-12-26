package io.github.mauriciotorrez1.pos.core.alerts;

/** The alert was already acknowledged or dismissed; a review is final. */
public class FraudAlertAlreadyResolvedException extends RuntimeException {

    private static final long serialVersionUID = 1L;

    /** Creates the exception. */
    public FraudAlertAlreadyResolvedException() {
        super("The fraud alert was already reviewed");
    }
}
