/**
 * The points of the tradesmen club (F2-06, ADR 0101). The registers compute every movement; the core keeps the
 * append-only ledger ({@code loyalty_entry}) once per movement and relays it, so every register adds up the same balance.
 */
@ApplicationModule(displayName = "Loyalty")
package io.github.mauriciotorrez1.pos.core.loyalty;

import org.springframework.modulith.ApplicationModule;
