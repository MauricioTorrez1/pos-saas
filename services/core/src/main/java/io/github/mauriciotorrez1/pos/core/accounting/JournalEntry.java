package io.github.mauriciotorrez1.pos.core.accounting;

import java.time.Instant;
import java.time.LocalDate;
import java.util.List;
import java.util.UUID;

/**
 * A stored entry (póliza) with its lines (ADR 0150).
 *
 * @param id               the entry
 * @param number           consecutive per business
 * @param date             the day it counts on
 * @param kind             {@code income}, {@code expense} or {@code journal}
 * @param source           what made it, such as {@code cash_cut} or {@code manual}
 * @param sourceId         the record that made an automatic entry, or {@code null}
 * @param description      what it is
 * @param note             what an automatic entry could not value, or {@code null}
 * @param reversesEntryId  the entry this one reverses, or {@code null}
 * @param reversedByEntryId the entry that reversed this one, or {@code null}
 * @param createdBy        who typed it, or {@code null} for the system
 * @param createdAt        when it was stored
 * @param totalCents       the sum of its debits, equal to the sum of its credits
 * @param lines            its lines, in order
 */
public record JournalEntry(UUID id, long number, LocalDate date, String kind, String source, UUID sourceId,
                           String description, String note, UUID reversesEntryId, UUID reversedByEntryId,
                           UUID createdBy, Instant createdAt, long totalCents, List<Line> lines) {

    /**
     * One line of a stored entry.
     *
     * @param number        its position, from 1
     * @param accountId     the account
     * @param accountNumber the number of the account
     * @param accountName   the name of the account
     * @param satCode       the grouping code of the account
     * @param debitCents    the debit, or zero
     * @param creditCents   the credit, or zero
     * @param description   what it is
     */
    public record Line(int number, UUID accountId, String accountNumber, String accountName, String satCode,
                       long debitCents, long creditCents, String description) {
    }
}
