/**
 * Accounting (F5-12 to F5-14, ADR 0150): the chart of accounts of each business mapped to the SAT grouping code, an
 * append-only journal that the database keeps balanced, the automatic entries of cash cuts, purchases and payments,
 * and the trial balance, income statement, VAT summary and exports that the accountant reads.
 */
@ApplicationModule(displayName = "Accounting")
package io.github.mauriciotorrez1.pos.core.accounting;

import org.springframework.modulith.ApplicationModule;
