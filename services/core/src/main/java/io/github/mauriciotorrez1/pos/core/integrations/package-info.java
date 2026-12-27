/**
 * Integrations of a business with its own programs (F4-10, F4-11, ADR 0154): API keys that open a read-only, versioned
 * API of the catalog, the stock and the sales, and outgoing webhooks that tell a URL of the business, signed, when a
 * sale completes, the stock changes or a product changes.
 */
@ApplicationModule(displayName = "Integrations")
package io.github.mauriciotorrez1.pos.core.integrations;

import org.springframework.modulith.ApplicationModule;
