/**
 * Controlled products (F4-16, F4-17, F4-20, ADR 0148): the lots and expiries, the serial numbers and the age checks that
 * registers upload with their sales, returns, receipts and write-offs. They are sub-ledgers next to the stock ledger of
 * the inventory, which they never change: a product's stock is still the sum of its movements.
 */
@ApplicationModule(displayName = "Traceability")
package io.github.mauriciotorrez1.pos.core.traceability;

import org.springframework.modulith.ApplicationModule;
