/**
 * The public storefront of a business (F3-01, F3-02, ADR 0155): the products the owner published, with their price
 * with VAT and a stock state that keeps back a safety margin, served without a session to the public pages of the
 * panel through a narrow read model that never carries a cost, a code or an exact stock. The owner turns the storefront
 * on and off and picks what is public.
 */
@ApplicationModule(displayName = "Storefront")
package io.github.mauriciotorrez1.pos.core.storefront;

import org.springframework.modulith.ApplicationModule;
