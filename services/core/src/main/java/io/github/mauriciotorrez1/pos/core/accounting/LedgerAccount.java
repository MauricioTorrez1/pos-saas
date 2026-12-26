package io.github.mauriciotorrez1.pos.core.accounting;

import java.util.UUID;

/**
 * An account of the chart of a business (ADR 0150).
 *
 * @param id        the account
 * @param number    the account number of the business (NumCta)
 * @param name      its name
 * @param satCode   its SAT grouping code
 * @param level     1 for a summary account, 2 for an account entries post to
 * @param parentId  the summary account of a level 2 account; {@code null} at level 1
 * @param type      what it is, deduced from the grouping code
 * @param nature    {@code D} for a debit balance, {@code A} for a credit balance
 * @param systemKey the key of the automatic entries, or {@code null} for an account the owner added
 * @param active    {@code false} once deactivated: new entries cannot use it
 */
public record LedgerAccount(UUID id, String number, String name, String satCode, int level, UUID parentId,
                            AccountType type, String nature, String systemKey, boolean active) {

    /**
     * Tells whether entries may post to it.
     *
     * @return {@code true} for an active level 2 account
     */
    public boolean postable() {
        return level == 2 && active;
    }
}
