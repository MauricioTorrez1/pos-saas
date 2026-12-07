package io.github.mauriciotorrez1.pos.core.customers;

import java.util.List;

/** The data of a customer breaks a rule. The message never repeats a value, because the values are personal data. */
public class InvalidCustomerException extends RuntimeException {

    private final transient List<CustomerFieldError> errors;

    /**
     * @param errors every rule broken, at least one
     */
    public InvalidCustomerException(List<CustomerFieldError> errors) {
        super("The customer data breaks " + errors.size() + " rule(s): "
                + errors.stream().map(error -> error.field() + " " + error.code()).toList());
        this.errors = List.copyOf(errors);
    }

    /**
     * Lists the rules broken.
     *
     * @return the field errors
     */
    public List<CustomerFieldError> errors() {
        return errors;
    }
}
