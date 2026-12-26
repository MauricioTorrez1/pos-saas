package io.github.mauriciotorrez1.pos.core.accounting;

import java.time.LocalDate;
import java.util.List;
import java.util.Objects;
import java.util.UUID;

/**
 * An entry before it is stored: what {@link Journal#post} writes in one go.
 *
 * @param date        the day it counts on
 * @param kind        its SAT kind
 * @param source      what made it
 * @param sourceId    the record that made an automatic entry; {@code null} for manual entries and reversals
 * @param description what it is, for the accountant
 * @param note        what an automatic entry could not value, or {@code null}
 * @param reverses    the entry a reversal undoes, or {@code null}
 * @param lines       its lines; their debits and credits must be equal
 */
public record EntryDraft(LocalDate date, EntryKind kind, EntrySource source, UUID sourceId, String description,
                         String note, UUID reverses, List<Line> lines) {

    /** Copies the lines and checks the mandatory fields. */
    public EntryDraft {
        Objects.requireNonNull(date, "date");
        Objects.requireNonNull(kind, "kind");
        Objects.requireNonNull(source, "source");
        Objects.requireNonNull(description, "description");
        lines = List.copyOf(lines);
    }

    /**
     * Returns the sum of the debits.
     *
     * @return cents
     */
    public long totalDebitCents() {
        return lines.stream().mapToLong(Line::debitCents).sum();
    }

    /**
     * Returns the sum of the credits.
     *
     * @return cents
     */
    public long totalCreditCents() {
        return lines.stream().mapToLong(Line::creditCents).sum();
    }

    /**
     * One line of a draft: an account and one side.
     *
     * @param accountId   the account
     * @param debitCents  the debit, or zero
     * @param creditCents the credit, or zero
     * @param description what it is
     */
    public record Line(UUID accountId, long debitCents, long creditCents, String description) {
    }
}
