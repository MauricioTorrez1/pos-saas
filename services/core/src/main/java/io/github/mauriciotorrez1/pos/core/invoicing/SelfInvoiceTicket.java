package io.github.mauriciotorrez1.pos.core.invoicing;

import java.time.LocalDate;

/**
 * What the public portal shows of a ticket once its code and total match: enough for the buyer to recognize it and
 * nothing about anyone else (ADR 0088).
 *
 * @param businessName the name of the business that sold
 * @param folio the folio of the ticket
 * @param day the business day of the sale
 * @param totalCents the total of the ticket
 * @param lastDay the last day the portal invoices it
 * @param state whether it can be invoiced, and if not, why
 */
public record SelfInvoiceTicket(String businessName, long folio, LocalDate day, long totalCents, LocalDate lastDay,
        State state) {

    /** Whether the portal can invoice the ticket. */
    public enum State {
        /** It can be invoiced now. */
        AVAILABLE,
        /** It already has an invoice; the buyer who asked for it can download it again with the same RFC. */
        ALREADY_INVOICED,
        /** The month of the sale is over (SAT rule, ADR 0088). */
        OUT_OF_WINDOW,
        /** The sale is in a global invoice; the treatment of ADR 0088 sends the buyer to the store. */
        IN_GLOBAL,
        /** Part of the sale was returned; the store must invoice what was kept. */
        HAS_RETURNS
    }
}
