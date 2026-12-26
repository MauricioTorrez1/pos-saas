package io.github.mauriciotorrez1.pos.core.alerts;

import java.time.Instant;
import java.util.UUID;

/**
 * One record behind an alert: a sale, a return, a cash cut, a cash withdrawal or a price change.
 *
 * @param kind        {@code sale}, {@code return}, {@code cut}, {@code cash_out} or {@code price_change}
 * @param id          the id of the record
 * @param at          when it happened
 * @param amountCents the amount that matters for the alert (the sale, the refund, the shortage, the withdrawal), or
 *                    {@code null}
 * @param label       a short description in Spanish, such as the folio and register
 * @param productId   the product of a price change, so the panel can link it; {@code null} otherwise
 */
record EvidenceItem(String kind, UUID id, Instant at, Long amountCents, String label, UUID productId) {
}
