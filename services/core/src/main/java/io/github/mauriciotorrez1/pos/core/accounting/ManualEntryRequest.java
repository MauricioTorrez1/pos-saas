package io.github.mauriciotorrez1.pos.core.accounting;

import java.time.LocalDate;
import java.util.List;
import java.util.UUID;

/**
 * An entry the owner types (ADR 0150), such as the rent, a bank fee or the reclassification of a drawer withdrawal.
 *
 * @param date        the day it counts on, not in the future
 * @param kind        {@code income}, {@code expense} or {@code journal}; {@code journal} when absent
 * @param description what it is, 1 to 300 characters
 * @param lines       2 to 100 lines that balance
 */
public record ManualEntryRequest(LocalDate date, String kind, String description, List<Line> lines) {

    /**
     * One line: an active account and one side, in cents.
     *
     * @param accountId   the account
     * @param debitCents  the debit, or {@code null} or zero
     * @param creditCents the credit, or {@code null} or zero
     * @param description what it is; the description of the entry when absent
     */
    public record Line(UUID accountId, Long debitCents, Long creditCents, String description) {
    }
}
