package io.github.mauriciotorrez1.pos.core.customers;

import java.util.UUID;

/** The business has no customer with that id. */
public class CustomerNotFoundException extends RuntimeException {

    /**
     * @param id the customer that was asked for
     */
    public CustomerNotFoundException(UUID id) {
        super("The customer " + id + " does not exist");
    }
}
