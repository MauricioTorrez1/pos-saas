package io.github.mauriciotorrez1.pos.core.alerts;

/** The current business has no alert with that id. */
public class FraudAlertNotFoundException extends RuntimeException {

    private static final long serialVersionUID = 1L;

    /** Creates the exception. */
    public FraudAlertNotFoundException() {
        super("No such fraud alert");
    }
}
