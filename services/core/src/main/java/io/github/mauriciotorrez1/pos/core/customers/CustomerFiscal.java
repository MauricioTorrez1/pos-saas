package io.github.mauriciotorrez1.pos.core.customers;

/**
 * What a CFDI 4.0 needs of a customer as its receiver. Its {@code toString} hides the values, because a log line must
 * never carry an RFC.
 *
 * @param rfc        the RFC, upper case
 * @param legalName  the name as registered at the SAT
 * @param taxRegime  the SAT regime code, such as {@code 612}
 * @param postalCode the fiscal ZIP code
 * @param cfdiUse    the SAT CFDI use, such as {@code G03}
 */
public record CustomerFiscal(String rfc, String legalName, String taxRegime, String postalCode, String cfdiUse) {

    @Override
    public String toString() {
        return "CustomerFiscal[hidden]";
    }
}
