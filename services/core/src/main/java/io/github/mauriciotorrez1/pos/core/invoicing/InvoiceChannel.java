package io.github.mauriciotorrez1.pos.core.invoicing;

/** Who asks for an individual invoice, because the settings of a business may treat them differently (ADR 0093). */
enum InvoiceChannel {
    /** A user of the store, in the web panel. */
    PANEL,
    /** The buyer, in the public self-invoicing portal (ADR 0091). */
    PORTAL
}
