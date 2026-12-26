package io.github.mauriciotorrez1.pos.core.accounting;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * Collects the lines of an automatic entry against the system accounts. A zero amount writes nothing, and a negative
 * one goes to the other side, so a builder can post a net amount without checking its sign.
 */
final class Postings {

    private final Map<SystemAccount, UUID> accounts;
    private final List<EntryDraft.Line> lines = new ArrayList<>();

    Postings(Map<SystemAccount, UUID> accounts) {
        this.accounts = accounts;
    }

    /**
     * Debits an account.
     *
     * @param account     the system account
     * @param cents       the amount; negative credits it instead
     * @param description what it is
     */
    void debit(SystemAccount account, long cents, String description) {
        if (cents > 0) {
            lines.add(new EntryDraft.Line(idOf(account), cents, 0, description));
        } else if (cents < 0) {
            lines.add(new EntryDraft.Line(idOf(account), 0, -cents, description));
        }
    }

    /**
     * Credits an account.
     *
     * @param account     the system account
     * @param cents       the amount; negative debits it instead
     * @param description what it is
     */
    void credit(SystemAccount account, long cents, String description) {
        debit(account, -cents, description);
    }

    /**
     * Returns the net debit posted so far to an account (debits less credits).
     *
     * @param account the system account
     * @return cents, negative when the credits are larger
     */
    long netDebit(SystemAccount account) {
        UUID id = idOf(account);
        return lines.stream().filter(line -> line.accountId().equals(id))
                .mapToLong(line -> line.debitCents() - line.creditCents()).sum();
    }

    /**
     * Returns the lines collected, in the order they were posted.
     *
     * @return the lines
     */
    List<EntryDraft.Line> lines() {
        return List.copyOf(lines);
    }

    private UUID idOf(SystemAccount account) {
        UUID id = accounts.get(account);
        if (id == null) {
            throw new IllegalStateException("The chart has no account for " + account.key());
        }
        return id;
    }
}
