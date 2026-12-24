/**
 * The repair orders of the workshop (F2-17, F2-19, ADR 0132). A register receives a device offline, gives it a folio and
 * moves it through the states of the repair; the core keeps the order and every change of state once, in append-only
 * tables, and sends to quarantine a change that does not follow the allowed transitions.
 */
@ApplicationModule(displayName = "Repairs")
package io.github.mauriciotorrez1.pos.core.repairs;

import org.springframework.modulith.ApplicationModule;
