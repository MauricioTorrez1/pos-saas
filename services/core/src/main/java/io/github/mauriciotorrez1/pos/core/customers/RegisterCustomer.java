package io.github.mauriciotorrez1.pos.core.customers;

import java.time.Instant;
import java.util.UUID;

/**
 * The whole state of a customer as a register sent it in a {@code customer.upserted} operation (ADR 0087).
 *
 * @param id                   the customer
 * @param draft                its data; ignored when it is erased
 * @param erased               whether the register erased it
 * @param privacyNoticeVersion the notice the customer accepted
 * @param privacyAcceptedAt    when the customer accepted it
 * @param privacyRecordedBy    the person who recorded the acceptance
 * @param revision             the revision of this copy; the higher one wins
 * @param savedBy              the person who saved this copy at the register
 */
record RegisterCustomer(UUID id, CustomerDraft draft, boolean erased, int privacyNoticeVersion, Instant privacyAcceptedAt,
                        UUID privacyRecordedBy, long revision, UUID savedBy) {

    @Override
    public String toString() {
        return "RegisterCustomer[id=" + id + ", revision=" + revision + ", erased=" + erased + "]";
    }
}
