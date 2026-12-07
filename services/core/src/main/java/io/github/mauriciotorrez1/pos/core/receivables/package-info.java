/**
 * The accounts of customers (F2-09, F2-10, ADR 0091): what each one owes on credit, the payments on account, the aging
 * of balances and the statement. The balance is never stored; it is the sum of an append-only ledger
 * ({@code account_entry}) that every register feeds, so entries made offline merge without conflicts.
 */
@ApplicationModule(displayName = "Receivables")
package io.github.mauriciotorrez1.pos.core.receivables;

import org.springframework.modulith.ApplicationModule;
