package io.github.mauriciotorrez1.pos.core.customers;

import java.time.Instant;
import java.util.UUID;

/**
 * A customer as the core keeps it. Its {@code toString} hides the personal data.
 *
 * @param id                   the UUIDv7 of the customer
 * @param name                 how the store calls the customer
 * @param phone                digits only, or {@code null}
 * @param email                the e-mail, or {@code null}
 * @param fiscal               the fiscal data, or {@code null} when the customer never asked for an invoice
 * @param notes                free notes of the store, or {@code null}
 * @param active               {@code false} once the store gave the customer up
 * @param erasedAt             when the personal data was erased at the request of the person, or {@code null}
 * @param privacyNoticeVersion the version of the privacy notice the customer accepted
 * @param privacyAcceptedAt    when it was accepted
 * @param revision             raised by every change; the highest one wins between the panel and the registers
 * @param createdAt            when the customer was created in the core
 * @param updatedAt            when it last changed in the core
 * @param creditLimitCents     what the customer may owe on credit, in cents; 0 means no credit (ADR 0094)
 */
public record Customer(UUID id, String name, String phone, String email, CustomerFiscal fiscal, String notes, boolean active,
                       Instant erasedAt, int privacyNoticeVersion, Instant privacyAcceptedAt, long revision, Instant createdAt,
                       Instant updatedAt, long creditLimitCents) {

    /**
     * Tells whether the personal data of the customer was erased.
     *
     * @return {@code true} if it was
     */
    public boolean erased() {
        return erasedAt != null;
    }

    @Override
    public String toString() {
        return "Customer[id=" + id + ", revision=" + revision + "]";
    }
}
