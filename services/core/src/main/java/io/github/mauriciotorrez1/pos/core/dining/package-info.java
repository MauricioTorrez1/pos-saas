/**
 * Tables and kitchen tickets (F4-19, ADR 0157): the modules the owner turns on for the business, the map of tables of
 * each branch and the kitchen stations with the products they prepare, which the registers read whole, and the table a
 * completed sale charged. The open check of a table lives in the register; only the sale comes up.
 */
@ApplicationModule(displayName = "Dining")
package io.github.mauriciotorrez1.pos.core.dining;

import org.springframework.modulith.ApplicationModule;
