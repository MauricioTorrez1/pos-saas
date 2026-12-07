package io.github.mauriciotorrez1.pos.core.customers;

import io.github.mauriciotorrez1.pos.core.invoicing.FieldError;
import io.github.mauriciotorrez1.pos.core.invoicing.FiscalDataValidator;
import io.github.mauriciotorrez1.pos.core.invoicing.Receiver;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.regex.Pattern;

/**
 * Cleans and checks what was typed for a customer. The register applies the same rules in TypeScript, and the shared
 * JSON Schema checks the shape of what it sends (ADR 0092). The fiscal rules are the ones an invoice uses, so a customer
 * saved here can always be invoiced.
 */
final class CustomerRules {

    static final int MAX_NAME = 120;
    static final int MAX_EMAIL = 254;
    static final int MAX_NOTES = 500;
    /** The name an erased customer keeps, so its old sales still read sensibly. */
    static final String ERASED_NAME = "Cliente eliminado";

    private static final Pattern PHONE = Pattern.compile("^\\+?[0-9]{7,15}$");
    private static final Pattern PHONE_SEPARATORS = Pattern.compile("[\\s().-]");
    private static final Pattern EMAIL = Pattern.compile("^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$");

    private CustomerRules() {
    }

    /**
     * Cleans a draft and checks every rule.
     *
     * @param draft what was typed
     * @return the draft as it is stored: trimmed, the phone with digits only, the RFC in upper case, empty texts as {@code null}
     * @throws InvalidCustomerException listing every rule broken
     */
    static CustomerDraft clean(CustomerDraft draft) {
        List<CustomerFieldError> errors = new ArrayList<>();
        String name = blankToNull(draft.name());
        if (name == null) {
            errors.add(new CustomerFieldError("name", "required"));
        } else if (name.codePointCount(0, name.length()) > MAX_NAME) {
            errors.add(new CustomerFieldError("name", "too_long"));
        }
        String phone = phone(draft.phone());
        if (phone != null && !PHONE.matcher(phone).matches()) {
            errors.add(new CustomerFieldError("phone", "invalid_format"));
        }
        String email = blankToNull(draft.email());
        if (email != null && (email.length() > MAX_EMAIL || !EMAIL.matcher(email).matches())) {
            errors.add(new CustomerFieldError("email", "invalid_format"));
        }
        String notes = blankToNull(draft.notes());
        if (notes != null && notes.codePointCount(0, notes.length()) > MAX_NOTES) {
            errors.add(new CustomerFieldError("notes", "too_long"));
        }
        CustomerFiscal fiscal = fiscal(draft.fiscal(), errors);
        if (!errors.isEmpty()) {
            throw new InvalidCustomerException(errors);
        }
        return new CustomerDraft(name, phone, email, fiscal, notes, draft.active() == null ? Boolean.TRUE : draft.active());
    }

    /**
     * Turns a typed phone into the digits that are stored: spaces, dashes, dots and parentheses go away.
     *
     * @param typed the phone as typed, or {@code null}
     * @return the digits with an optional leading +, or {@code null} when nothing was typed
     */
    static String phone(String typed) {
        String trimmed = blankToNull(typed);
        return trimmed == null ? null : PHONE_SEPARATORS.matcher(trimmed).replaceAll("");
    }

    private static CustomerFiscal fiscal(CustomerFiscal typed, List<CustomerFieldError> errors) {
        if (typed == null || allBlank(typed)) {
            return null;
        }
        CustomerFiscal clean = new CustomerFiscal(upper(typed.rfc()), blankToNull(typed.legalName()), blankToNull(typed.taxRegime()),
                blankToNull(typed.postalCode()), upper(typed.cfdiUse()));
        List<FieldError> broken = FiscalDataValidator.validate(new Receiver(clean.legalName(), clean.rfc(), clean.taxRegime(),
                clean.cfdiUse(), clean.postalCode(), null));
        for (FieldError error : broken) {
            errors.add(new CustomerFieldError(fiscalField(error.field()), error.code()));
        }
        return clean;
    }

    /** The validator names the fields of an invoice receiver; a customer names them its own way. */
    private static String fiscalField(String receiverField) {
        return switch (receiverField) {
            case "receiver.taxId" -> "fiscal.rfc";
            case "receiver.legalName" -> "fiscal.legalName";
            case "receiver.taxRegime" -> "fiscal.taxRegime";
            case "receiver.cfdiUse" -> "fiscal.cfdiUse";
            case "receiver.zipCode" -> "fiscal.postalCode";
            default -> "fiscal";
        };
    }

    private static boolean allBlank(CustomerFiscal fiscal) {
        return blankToNull(fiscal.rfc()) == null && blankToNull(fiscal.legalName()) == null && blankToNull(fiscal.taxRegime()) == null
                && blankToNull(fiscal.postalCode()) == null && blankToNull(fiscal.cfdiUse()) == null;
    }

    private static String upper(String value) {
        String trimmed = blankToNull(value);
        return trimmed == null ? null : trimmed.toUpperCase(Locale.ROOT);
    }

    private static String blankToNull(String value) {
        if (value == null) {
            return null;
        }
        String trimmed = value.strip();
        return trimmed.isEmpty() ? null : trimmed;
    }
}
