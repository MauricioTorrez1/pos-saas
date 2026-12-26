package io.github.mauriciotorrez1.pos.core.accounting;

import java.time.LocalDate;
import java.util.List;
import java.util.UUID;

/**
 * The trial balance (balanza de comprobación) of a range of days (ADR 0150, section 6).
 *
 * @param from         the first day
 * @param to           the last day, included
 * @param rows         the accounts with a balance or movements, summary accounts before their accounts
 * @param debitCents   the debits of the range; always equal to the credits
 * @param creditCents  the credits of the range
 */
public record TrialBalance(LocalDate from, LocalDate to, List<Row> rows, long debitCents, long creditCents) {

    /**
     * One account of the trial balance. Balances are on the side of its nature: a negative one is unusual.
     *
     * @param accountId    the account
     * @param number       its number
     * @param name         its name
     * @param satCode      its grouping code
     * @param level        1 for a summary account
     * @param nature       {@code D} or {@code A}
     * @param openingCents the balance before the first day
     * @param debitCents   the debits of the range
     * @param creditCents  the credits of the range
     * @param closingCents the balance at the end of the last day
     */
    public record Row(UUID accountId, String number, String name, String satCode, int level, String nature,
                      long openingCents, long debitCents, long creditCents, long closingCents) {
    }
}
