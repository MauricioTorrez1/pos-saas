package io.github.mauriciotorrez1.pos.core.sales;

import io.github.mauriciotorrez1.pos.core.promotions.CouponRedemptions;
import io.github.mauriciotorrez1.pos.core.promotions.SalePromotionCheck;
import io.github.mauriciotorrez1.pos.core.promotions.SalePromotionCheck.ClaimedDiscount;
import io.github.mauriciotorrez1.pos.core.promotions.SalePromotionCheck.ClaimedLine;
import io.github.mauriciotorrez1.pos.core.receivables.AccountEntryException;
import io.github.mauriciotorrez1.pos.core.receivables.AccountLedger;
import io.github.mauriciotorrez1.pos.core.dining.DiningSales;
import io.github.mauriciotorrez1.pos.core.traceability.ControlledStock;
import io.github.mauriciotorrez1.pos.ingest.OperationRecorder;
import io.github.mauriciotorrez1.pos.ingest.OperationRejectedException;
import io.github.mauriciotorrez1.pos.ingest.Payload;
import io.github.mauriciotorrez1.pos.ingest.RegisterOperation;
import java.time.Instant;
import java.time.LocalDate;
import java.time.OffsetDateTime;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.JsonNode;

/**
 * Stores the sales and returns that a register uploads (RF-021, ADR 0046). A completed sale is never
 * edited (ADR 0030): a return is its own record next to the sale. The core checks again what the
 * register already checked, because it cannot trust a client: a sale whose lines or payments do not add
 * up, or a return of more than was sold, goes to quarantine instead of into the books. The promotions of a sale are
 * checked again with the rules of the core; a different discount is flagged for the owner, never rejected (ADR 0144).
 * The modifiers and the ingredients of a line are stored with it, and a return gives back its share of the ingredients
 * (ADR 0152).
 */
@Component
class SalesOperationRecorder implements OperationRecorder {

    private static final String SALE_COMPLETED = "sale.completed";
    private static final String RETURN_REGISTERED = "return.registered";
    /** The part of a sale left on the customer's credit (ADR 0097). */
    private static final String ACCOUNT = "account";
    /** The zone the register reads its days in (ADR 0060). A sale without a business date counts on its local day. */
    static final ZoneId REGISTER_ZONE = ZoneId.of("America/Mexico_City");

    private final JdbcTemplate jdbc;
    private final AccountLedger ledger;
    private final SalePromotionCheck promotionCheck;
    private final ControlledStock controlledStock;
    private final CouponRedemptions coupons;
    private final DiningSales diningSales;

    SalesOperationRecorder(JdbcTemplate jdbc, AccountLedger ledger, SalePromotionCheck promotionCheck, ControlledStock controlledStock,
                           CouponRedemptions coupons, DiningSales diningSales) {
        this.jdbc = jdbc;
        this.ledger = ledger;
        this.promotionCheck = promotionCheck;
        this.controlledStock = controlledStock;
        this.coupons = coupons;
        this.diningSales = diningSales;
    }

    @Override
    public Set<String> types() {
        return Set.of(SALE_COMPLETED, RETURN_REGISTERED);
    }

    @Override
    @Transactional(propagation = Propagation.MANDATORY)
    public void record(RegisterOperation operation) {
        if (SALE_COMPLETED.equals(operation.type())) {
            recordSale(operation);
        } else {
            recordReturn(operation);
        }
    }

    private void recordSale(RegisterOperation operation) {
        JsonNode sale = operation.payload();
        UUID saleId = Payload.uuid(sale, "saleId");
        checkSaleAddsUp(sale);
        if (exists("SELECT count(*) FROM sale WHERE id = ?", saleId)) {
            throw new OperationRejectedException("The sale was already recorded by another operation");
        }
        OffsetDateTime completedAt = Payload.moment(sale, "completedAt");
        jdbc.update("""
                INSERT INTO sale (id, op_id, register_id, folio, cash_session_id, cashier_id, completed_at, business_date,
                                  subtotal_cents, tax_cents, total_cents, customer_id)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                saleId, operation.opId(), operation.registerId(), Payload.number(sale, "folio"),
                Payload.nullableUuid(sale, "cashSessionId"), Payload.nullableUuid(sale, "cashierId"),
                completedAt, businessDateOf(sale, completedAt), Payload.number(sale, "subtotalCents"),
                Payload.number(sale, "taxCents"), Payload.number(sale, "totalCents"), Payload.nullableUuid(sale, "customerId"));
        List<ClaimedLine> promoted = new ArrayList<>();
        for (JsonNode line : sale.get("lines")) {
            JsonNode promotion = line.get("promotion");
            UUID lineId = Payload.uuid(line, "id");
            jdbc.update("""
                    INSERT INTO sale_line (id, sale_id, line_number, product_id, product_name, unit, quantity_milli,
                                           unit_price_e4, tax_factor, tax_rate_bp, subtotal_cents, tax_cents, line_total_cents,
                                           promotion_base_cents, made_to_order)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    lineId, saleId, Payload.number(line, "lineNumber"), Payload.uuid(line, "productId"),
                    Payload.text(line, "productName"), Payload.text(line, "unit"), Payload.number(line, "quantityMilli"),
                    Payload.number(line, "unitPriceE4"), Payload.text(line, "taxFactor"), (int) Payload.number(line, "taxRateBp"),
                    Payload.number(line, "subtotalCents"), Payload.number(line, "taxCents"), Payload.number(line, "lineTotalCents"),
                    promotion == null ? null : Payload.number(promotion, "baseAmountCents"), line.has("madeToOrder"));
            // The options and the ingredients of a line of the ice-cream shop (F4-13, F4-14, ADR 0152).
            recordLineComposition(saleId, line);
            if (promotion != null) {
                promoted.add(recordLinePromotions(saleId, line, promotion));
            }
        }
        for (JsonNode payment : sale.get("payments")) {
            // localFolio is optional in the schema: a register before 0.2.39 does not send it (E1-83, ADR 0126).
            jdbc.update("INSERT INTO sale_payment (id, sale_id, method, amount_cents, reference, local_folio) VALUES (?, ?, ?, ?, ?, ?)",
                    Payload.uuid(payment, "id"), saleId, Payload.text(payment, "method"),
                    Payload.number(payment, "amountCents"), Payload.nullableText(payment, "reference"),
                    Payload.nullableText(payment, "localFolio"));
            if (ACCOUNT.equals(Payload.text(payment, "method"))) {
                // The part left on credit becomes a charge in the same transaction (ADR 0097).
                chargeToAccount(saleId, Payload.nullableUuid(sale, "customerId"), Payload.uuid(payment, "id"),
                        Payload.number(payment, "amountCents"), completedAt.toInstant(), Payload.nullableUuid(sale, "cashierId"));
            }
        }
        // The use of its coupon, once per redemption id however often the sale arrives (F3-15, ADR 0153).
        JsonNode coupon = sale.get("coupon");
        CouponRedemptions.SaleCoupon saleCoupon = coupon == null
                ? CouponRedemptions.SaleCoupon.NONE
                : coupons.recordSale(saleId, operation.registerId(), Payload.nullableUuid(sale, "customerId"), completedAt, coupon);
        promotionCheck.check(saleId, completedAt, promoted, saleCoupon);
        // The lots, serials and age check of controlled products (F4-16, F4-17, F4-20, ADR 0148).
        controlledStock.recordSale(operation);
        // The table it charged (F4-19, ADR 0157).
        diningSales.recordSale(operation);
    }

    /**
     * Stores what the promotions took off a line (F3-14). The register is trusted with the amount the customer paid, but
     * a line whose discounts do not explain its total is wrong data, so it goes to quarantine like any line that does
     * not add up. Whether the discount itself is right is for {@link SalePromotionCheck}.
     */
    private ClaimedLine recordLinePromotions(UUID saleId, JsonNode line, JsonNode promotion) {
        UUID lineId = Payload.uuid(line, "id");
        long base = Payload.number(promotion, "baseAmountCents");
        List<ClaimedDiscount> discounts = new ArrayList<>();
        for (JsonNode discount : promotion.get("discounts")) {
            discounts.add(new ClaimedDiscount(Payload.uuid(discount, "ruleId"), Payload.number(discount, "ruleRevision"),
                    Payload.number(discount, "discountCents")));
        }
        // Promotions never discount the modifiers: the core evaluates the price of the product alone, as the register did.
        long quantityMilli = Payload.number(line, "quantityMilli");
        long modifiersCents = Math.multiplyExact(modifiersE4(line) / 100, quantityMilli) / 1000;
        ClaimedLine claimed = new ClaimedLine(lineId, Payload.uuid(line, "productId"), Payload.number(line, "unitPriceE4") - modifiersE4(line),
                quantityMilli, Payload.text(line, "unit"), base - modifiersCents, discounts);
        if (base - claimed.discountCents() != Payload.number(line, "lineTotalCents")) {
            throw new OperationRejectedException("A line does not add up: its price before promotions minus their discounts is not its total");
        }
        int position = 0;
        for (JsonNode discount : promotion.get("discounts")) {
            ClaimedDiscount stored = discounts.get(position);
            position++;
            jdbc.update("""
                    INSERT INTO sale_line_promotion (sale_line_id, position, sale_id, rule_id, rule_revision, rule_name, discount_cents)
                    VALUES (?, ?, ?, ?, ?, ?, ?)
                    """, lineId, position, saleId, stored.ruleId(), stored.ruleRevision(), Payload.text(discount, "ruleName"),
                    stored.discountCents());
        }
        return claimed;
    }

    /**
     * Stores the options a line was sold with and what the whole line took out of each ingredient (F4-13, F4-14, ADR
     * 0152). The register priced the options into the unit price, so a unit price below them is wrong data.
     */
    private void recordLineComposition(UUID saleId, JsonNode line) {
        UUID lineId = Payload.uuid(line, "id");
        if (modifiersE4(line) > Payload.number(line, "unitPriceE4")) {
            throw new OperationRejectedException("A line costs less than the modifiers it was sold with");
        }
        JsonNode modifiers = line.get("modifiers");
        if (modifiers != null) {
            int position = 0;
            for (JsonNode modifier : modifiers) {
                position++;
                jdbc.update("""
                        INSERT INTO sale_line_modifier (sale_line_id, position, sale_id, option_id, group_name, option_name, price_cents)
                        VALUES (?, ?, ?, ?, ?, ?, ?)
                        """, lineId, position, saleId, Payload.uuid(modifier, "optionId"), Payload.text(modifier, "groupName"),
                        Payload.text(modifier, "optionName"), Payload.number(modifier, "priceCents"));
            }
        }
        JsonNode ingredients = line.get("ingredients");
        if (ingredients == null) {
            return;
        }
        Set<UUID> seen = new HashSet<>();
        for (JsonNode ingredient : ingredients) {
            UUID productId = Payload.uuid(ingredient, "productId");
            if (!seen.add(productId)) {
                throw new OperationRejectedException("A line names the same ingredient twice");
            }
            jdbc.update("""
                    INSERT INTO sale_line_ingredient (sale_line_id, sale_id, product_id, unit, quantity_milli) VALUES (?, ?, ?, ?, ?)
                    """, lineId, saleId, productId, Payload.text(ingredient, "unit"), Payload.number(ingredient, "quantityMilli"));
        }
    }

    /** What the modifiers of one unit of a line cost, in ten-thousandths of a peso like the unit price. */
    private static long modifiersE4(JsonNode line) {
        JsonNode modifiers = line.get("modifiers");
        long cents = 0;
        if (modifiers != null) {
            for (JsonNode modifier : modifiers) {
                cents += Payload.number(modifier, "priceCents");
            }
        }
        return cents * 100;
    }

    /**
     * Stores what a returned line put back into its ingredients (F4-13, ADR 0152). Nothing goes back beyond what the line
     * took, counting the earlier returns of the same line.
     */
    private void recordReturnedIngredients(UUID returnId, JsonNode line) {
        JsonNode ingredients = line.get("ingredients");
        if (ingredients == null) {
            return;
        }
        UUID returnLineId = Payload.uuid(line, "id");
        UUID saleLineId = Payload.uuid(line, "saleLineId");
        for (JsonNode ingredient : ingredients) {
            UUID productId = Payload.uuid(ingredient, "productId");
            List<Long> taken = jdbc.queryForList("SELECT quantity_milli FROM sale_line_ingredient WHERE sale_line_id = ? AND product_id = ?",
                    Long.class, saleLineId, productId);
            if (taken.isEmpty()) {
                throw new OperationRejectedException("A returned line gives back an ingredient its sale did not take");
            }
            jdbc.update("""
                    INSERT INTO sale_return_line_ingredient (return_line_id, return_id, sale_line_id, product_id, quantity_milli)
                    VALUES (?, ?, ?, ?, ?)
                    """, returnLineId, returnId, saleLineId, productId, Payload.number(ingredient, "quantityMilli"));
            Long returned = jdbc.queryForObject("""
                    SELECT coalesce(sum(quantity_milli), 0) FROM sale_return_line_ingredient WHERE sale_line_id = ? AND product_id = ?
                    """, Long.class, saleLineId, productId);
            if (returned != null && returned > taken.get(0)) {
                throw new OperationRejectedException("The return gives back more of an ingredient than the sale took");
            }
        }
    }

    private void chargeToAccount(UUID saleId, UUID customerId, UUID paymentId, long amountCents, Instant completedAt,
                                 UUID cashierId) {
        try {
            ledger.chargeSale(saleId, customerId, paymentId, amountCents, completedAt, cashierId);
        } catch (AccountEntryException e) {
            throw new OperationRejectedException(e.getMessage());
        }
    }

    /**
     * The day a sale counts on (E1-60, ADR 0076): the day a backdated capture sent, or else the local day it was
     * completed. A backdated day after the moment it was recorded cannot happen at a register, so it is refused.
     */
    static LocalDate businessDateOf(JsonNode sale, OffsetDateTime completedAt) {
        LocalDate completedOn = completedAt.atZoneSameInstant(REGISTER_ZONE).toLocalDate();
        LocalDate businessDate = Payload.nullableDate(sale, "businessDate");
        if (businessDate == null) {
            return completedOn;
        }
        if (businessDate.isAfter(completedOn)) {
            throw new OperationRejectedException("A sale cannot count on a day after the one it was recorded on");
        }
        return businessDate;
    }

    /** The totals, the lines and the payments must agree to the cent; a client that sends otherwise is wrong. */
    private static void checkSaleAddsUp(JsonNode sale) {
        long subtotal = 0;
        long tax = 0;
        long total = 0;
        for (JsonNode line : sale.get("lines")) {
            long lineSubtotal = Payload.number(line, "subtotalCents");
            long lineTax = Payload.number(line, "taxCents");
            long lineTotal = Payload.number(line, "lineTotalCents");
            if (lineSubtotal + lineTax != lineTotal) {
                throw new OperationRejectedException("A line does not add up: its base plus its VAT is not its total");
            }
            subtotal += lineSubtotal;
            tax += lineTax;
            total += lineTotal;
        }
        if (subtotal != Payload.number(sale, "subtotalCents") || tax != Payload.number(sale, "taxCents")
                || total != Payload.number(sale, "totalCents")) {
            throw new OperationRejectedException("The lines do not add up to the sale totals");
        }
        if (sumOf(sale.get("payments")) != total) {
            throw new OperationRejectedException("The payments do not add up to the total");
        }
    }

    private void recordReturn(RegisterOperation operation) {
        JsonNode payload = operation.payload();
        UUID returnId = Payload.uuid(payload, "returnId");
        UUID saleId = Payload.uuid(payload, "saleId");
        long total = Payload.number(payload, "totalCents");
        long refunded = 0;
        for (JsonNode line : payload.get("lines")) {
            refunded += Payload.number(line, "refundCents");
        }
        if (refunded != total) {
            throw new OperationRejectedException("The refund of the lines does not add up to the total of the return");
        }
        if (sumOf(payload.get("refunds")) != total) {
            throw new OperationRejectedException("The refunds given back do not add up to the total of the return");
        }
        if (!exists("SELECT count(*) FROM sale WHERE id = ?", saleId)) {
            throw new OperationRejectedException("The return belongs to a sale that the core does not have");
        }
        // Two returns of the same sale must not both pass the check below: they take turns on the sale.
        // A row lock is not possible because sale rows are append-only and the role cannot lock them for update.
        jdbc.queryForObject("SELECT pg_advisory_xact_lock(hashtextextended(?, 0))::text", String.class, saleId.toString());
        if (exists("SELECT count(*) FROM sale_return WHERE id = ?", returnId)) {
            throw new OperationRejectedException("The return was already recorded by another operation");
        }
        jdbc.update("""
                INSERT INTO sale_return (id, op_id, sale_id, cash_session_id, requested_by, authorized_by, reason, total_cents)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """,
                returnId, operation.opId(), saleId, Payload.uuid(payload, "cashSessionId"), Payload.uuid(payload, "requestedBy"),
                Payload.uuid(payload, "authorizedBy"), Payload.text(payload, "reason"), total);
        for (JsonNode line : payload.get("lines")) {
            jdbc.update("INSERT INTO sale_return_line (id, return_id, sale_line_id, quantity_milli, refund_cents) VALUES (?, ?, ?, ?, ?)",
                    Payload.uuid(line, "id"), returnId, Payload.uuid(line, "saleLineId"),
                    Payload.number(line, "quantityMilli"), Payload.number(line, "refundCents"));
            checkNothingReturnedBeyondTheSale(saleId, Payload.uuid(line, "saleLineId"));
            recordReturnedIngredients(returnId, line);
        }
        for (JsonNode refund : payload.get("refunds")) {
            jdbc.update("INSERT INTO sale_return_refund (id, return_id, method, amount_cents, reference) VALUES (?, ?, ?, ?, ?)",
                    Payload.uuid(refund, "id"), returnId, Payload.text(refund, "method"),
                    Payload.number(refund, "amountCents"), Payload.nullableText(refund, "reference"));
            if (ACCOUNT.equals(Payload.text(refund, "method"))) {
                try {
                    ledger.refundSale(saleId, Payload.uuid(refund, "id"), Payload.number(refund, "amountCents"), operation.occurredAt(),
                            Payload.uuid(payload, "requestedBy"));
                } catch (AccountEntryException e) {
                    throw new OperationRejectedException(e.getMessage());
                }
            }
        }
        controlledStock.recordReturn(operation);
    }

    /** Nothing is returned beyond what was sold, counting what earlier returns and this one already took. */
    private void checkNothingReturnedBeyondTheSale(UUID saleId, UUID saleLineId) {
        List<Long> available = jdbc.queryForList("""
                SELECT l.quantity_milli - COALESCE((SELECT sum(r.quantity_milli) FROM sale_return_line r
                                                    WHERE r.sale_line_id = l.id), 0)
                FROM sale_line l WHERE l.id = ? AND l.sale_id = ?
                """, Long.class, saleLineId, saleId);
        if (available.isEmpty()) {
            throw new OperationRejectedException("A returned line does not belong to the sale");
        }
        // The line of this return is already inserted, so what is left must not be negative.
        if (available.get(0) < 0) {
            throw new OperationRejectedException("The return takes back more than was sold");
        }
    }

    private static long sumOf(JsonNode flows) {
        long sum = 0;
        for (JsonNode flow : flows) {
            sum += Payload.number(flow, "amountCents");
        }
        return sum;
    }

    private boolean exists(String countQuery, UUID id) {
        Integer count = jdbc.queryForObject(countQuery, Integer.class, id);
        return count != null && count > 0;
    }
}
