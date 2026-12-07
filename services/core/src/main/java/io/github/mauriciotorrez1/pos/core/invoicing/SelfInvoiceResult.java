package io.github.mauriciotorrez1.pos.core.invoicing;

import java.util.UUID;

/**
 * The invoice the portal stamped, or found already stamped for the same RFC.
 *
 * @param fiscalUuid the UUID the SAT gave the invoice
 * @param folio the folio of the ticket
 * @param totalCents the total of the invoice
 * @param emailSent whether the provider accepted to e-mail it
 * @param downloadToken a signed link that downloads its PDF and XML for a day
 */
public record SelfInvoiceResult(UUID fiscalUuid, long folio, long totalCents, boolean emailSent, String downloadToken) {
}
