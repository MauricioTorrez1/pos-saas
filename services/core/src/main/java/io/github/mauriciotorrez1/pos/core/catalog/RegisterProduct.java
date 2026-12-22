package io.github.mauriciotorrez1.pos.core.catalog;

import io.github.mauriciotorrez1.pos.money.TaxRate;
import io.github.mauriciotorrez1.pos.money.Unit;
import java.time.Instant;
import java.util.List;
import java.util.UUID;

/**
 * A product as a register created it ({@code product.created}, ADR 0057), already read from the operation.
 *
 * @param id          the id the register gave it, a UUIDv7
 * @param opId        the operation that brought it, which becomes the idempotency key of the product
 * @param name        the name
 * @param unit        the base unit
 * @param unitPriceE4 the price with VAT included, in ten-thousandths of a peso (ADR 0011)
 * @param tax         the VAT rate
 * @param unitCostE6  the cost the owner typed, in millionths of a peso, or {@code null} when none was typed
 * @param barcodes    the barcodes, possibly empty
 * @param active      whether it is for sale
 * @param createdBy   the user of the register who created it
 * @param occurredAt  when it was created in the register
 */
record RegisterProduct(UUID id, UUID opId, String name, Unit unit, long unitPriceE4, TaxRate tax, Long unitCostE6,
                       List<String> barcodes, boolean active, UUID createdBy, Instant occurredAt) {
}
