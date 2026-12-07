package io.github.mauriciotorrez1.pos.core.customers;

/** The customer changed after the screen read it, so saving the old copy would undo somebody else's change. */
public class StaleCustomerException extends RuntimeException {

    private final transient Customer current;

    /**
     * @param current the customer as it is now
     */
    public StaleCustomerException(Customer current) {
        super("The customer changed since it was read; it is at revision " + current.revision());
        this.current = current;
    }

    /**
     * Returns the customer as it is now, so the screen can show it.
     *
     * @return the current customer
     */
    public Customer current() {
        return current;
    }
}
