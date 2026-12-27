/**
 * Self-service onboarding (F4-01, F4-02, F4-03, ADR 0156): the public sign-up that creates a business with its owner
 * account, the setup wizard by business type and the plan page. It depends on identity (accounts), tenancy (plans and
 * setup) and invoicing (only for the bot challenge); nothing depends on it.
 */
@ApplicationModule(displayName = "Onboarding")
package io.github.mauriciotorrez1.pos.core.onboarding;

import org.springframework.modulith.ApplicationModule;
