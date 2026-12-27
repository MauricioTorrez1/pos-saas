/**
 * Plans, their limits and the setup of a business by its type (F4-02, F4-03, ADR 0156). It knows nothing of people or
 * of the web: other modules ask it whether there is room for one more branch, register, person or product, and the
 * onboarding module applies the defaults of a business type through it. It never takes part in a sale or a sync.
 */
@ApplicationModule(displayName = "Tenancy")
package io.github.mauriciotorrez1.pos.core.tenancy;

import org.springframework.modulith.ApplicationModule;
