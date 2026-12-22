package io.github.mauriciotorrez1.pos.core.catalog;

import io.github.mauriciotorrez1.pos.money.TaxRate;
import io.github.mauriciotorrez1.pos.money.Unit;
import java.time.Instant;
import java.util.List;
import java.util.UUID;

/**
 * An edit of a product that a register uploaded ({@code product.updated}, ADR 0058), already read from the operation.
 * A field the owner did not touch is {@code null}; the barcode lists are empty when no code was added or removed.
 *
 * @param opId            the operation that brought it
 * @param productId       the product
 * @param name            the name before and after, or {@code null}
 * @param unit            the base unit before and after, or {@code null}
 * @param tax             the VAT rate before and after, or {@code null}
 * @param unitCost        the cost before and after, in millionths of a peso (either may be {@code null}), or {@code null}
 * @param active          whether it was and is for sale, or {@code null}
 * @param barcodesAdded   the codes the owner added
 * @param barcodesRemoved the codes the owner removed
 * @param changedBy       the user of the register who made the edit
 * @param occurredAt      when the edit was made in the register
 */
record RegisterProductEdit(UUID opId, UUID productId, Change<String> name, Change<Unit> unit, Change<TaxRate> tax,
                           Change<Long> unitCost, Change<Boolean> active, List<String> barcodesAdded,
                           List<String> barcodesRemoved, UUID changedBy, Instant occurredAt) {

    /**
     * One field of the edit.
     *
     * @param previous what the register had before, as it says
     * @param next     what it has now
     * @param <T>      the type of the field
     */
    record Change<T>(T previous, T next) {
    }
}
