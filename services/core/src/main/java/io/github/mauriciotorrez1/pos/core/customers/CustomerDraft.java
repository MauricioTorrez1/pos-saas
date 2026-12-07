package io.github.mauriciotorrez1.pos.core.customers;

/**
 * What a person typed for a customer, before the rules clean it. Its {@code toString} hides the values.
 *
 * @param name   the name; required
 * @param phone  the phone in any format, or {@code null}
 * @param email  the e-mail, or {@code null}
 * @param fiscal the fiscal data, or {@code null}
 * @param notes  free notes, or {@code null}
 * @param active whether the customer is active; {@code null} keeps it active
 */
public record CustomerDraft(String name, String phone, String email, CustomerFiscal fiscal, String notes, Boolean active) {

    @Override
    public String toString() {
        return "CustomerDraft[hidden]";
    }
}
