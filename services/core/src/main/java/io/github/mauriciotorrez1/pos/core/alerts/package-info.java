/**
 * Fraud alerts (F4-09, ADR 0146): a few explainable rules that compare what each person does with the business's own
 * usual numbers, store what they find for the owner, and send it by e-mail through the channel of the cut reports.
 */
@ApplicationModule(displayName = "Alerts")
package io.github.mauriciotorrez1.pos.core.alerts;

import org.springframework.modulith.ApplicationModule;
