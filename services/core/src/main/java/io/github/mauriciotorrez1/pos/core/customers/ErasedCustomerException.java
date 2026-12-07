package io.github.mauriciotorrez1.pos.core.customers;

import java.util.UUID;

/** The customer was erased at the request of the person, so nothing about it can change any more. */
public class ErasedCustomerException extends RuntimeException {

    /**
     * @param id the erased customer
     */
    public ErasedCustomerException(UUID id) {
        super("The customer " + id + " was erased and cannot change");
    }
}
