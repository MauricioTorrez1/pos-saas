package io.github.mauriciotorrez1.pos.core.accounting;

import java.time.LocalDate;
import java.time.format.DateTimeFormatter;
import java.util.Map;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

/**
 * Builds the entries of what the business buys (ADR 0150, section 4): a journal entry per received purchase, with its
 * VAT pending until paid, and an expense entry per payment to a supplier, which makes that VAT creditable on a cash
 * basis. It only reads; {@link Journal} stores what it builds.
 */
@Component
class PurchaseEntryBuilder {

    private static final DateTimeFormatter DAY = DateTimeFormatter.ofPattern("dd/MM/yyyy");

    private final JdbcTemplate jdbc;

    PurchaseEntryBuilder(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    /**
     * Builds the entry of a received purchase: inventory at its cost before VAT, the VAT that the payable adds, and what
     * is owed to the supplier.
     *
     * @param receiptId the receipt
     * @param accounts  the ids of the system accounts
     * @return the entry
     */
    EntryDraft buildReceipt(UUID receiptId, Map<SystemAccount, UUID> accounts) {
        Receipt receipt = jdbc.queryForObject("""
                SELECT r.folio, r.total_cents, (r.received_at AT TIME ZONE 'America/Mexico_City')::date AS day,
                       p.amount_cents AS payable_cents, s.name AS supplier
                FROM purchase_receipt r
                LEFT JOIN supplier_payable p ON p.receipt_id = r.id
                LEFT JOIN supplier s ON s.id = r.supplier_id
                WHERE r.id = ?
                """, (row, n) -> new Receipt(row.getInt("folio"), row.getLong("total_cents"), row.getObject("day", LocalDate.class),
                row.getObject("payable_cents", Long.class), row.getString("supplier")), receiptId);
        long vat = receipt.vatCents();
        Postings postings = new Postings(accounts);
        String text = "Compra recibida, folio " + receipt.folio() + (receipt.supplier() == null ? "" : ", " + receipt.supplier());
        postings.debit(SystemAccount.INVENTORY, receipt.totalCents(), text + " (sin IVA)");
        postings.debit(SystemAccount.VAT_CREDITABLE_PENDING, vat, "IVA de la compra, folio " + receipt.folio());
        postings.credit(SystemAccount.SUPPLIERS, receipt.totalCents() + vat, text);
        return new EntryDraft(receipt.day(), EntryKind.JOURNAL, EntrySource.PURCHASE_RECEIPT, receiptId,
                text + " del " + DAY.format(receipt.day()), null, null, postings.lines());
    }

    /**
     * Builds the entry of a payment to a supplier. Its share of the purchase's VAT becomes creditable; the payment that
     * settles the purchase moves exactly what is left, so no cents stay pending.
     *
     * @param paymentId the payment
     * @param accounts  the ids of the system accounts
     * @return the entry
     */
    EntryDraft buildPayment(UUID paymentId, Map<SystemAccount, UUID> accounts) {
        SupplierPayment payment = jdbc.queryForObject("""
                SELECT p.receipt_id, p.amount_cents, p.method, (p.paid_at AT TIME ZONE 'America/Mexico_City')::date AS day,
                       r.folio, r.total_cents, pay.amount_cents AS payable_cents, s.name AS supplier,
                       (SELECT COALESCE(sum(o.amount_cents), 0) FROM supplier_payment o
                        WHERE o.receipt_id = p.receipt_id AND (o.paid_at, o.id) < (p.paid_at, p.id)) AS paid_before
                FROM supplier_payment p
                JOIN purchase_receipt r ON r.id = p.receipt_id
                JOIN supplier_payable pay ON pay.receipt_id = p.receipt_id
                LEFT JOIN supplier s ON s.id = p.supplier_id
                WHERE p.id = ?
                """, (row, n) -> new SupplierPayment(row.getLong("amount_cents"), row.getString("method"),
                row.getObject("day", LocalDate.class), row.getInt("folio"),
                new Receipt(row.getInt("folio"), row.getLong("total_cents"), null, row.getLong("payable_cents"), row.getString("supplier")),
                row.getLong("paid_before")), paymentId);
        Receipt receipt = payment.receipt();
        long vat = receipt.vatCents();
        long payable = receipt.payableCents();
        long movedBefore = Math.min(vat, Money.share(Math.min(payment.paidBefore(), payable), vat, payable));
        long paidNow = payment.paidBefore() + payment.amountCents();
        long movedNow = paidNow >= payable ? vat : Math.min(vat, Money.share(paidNow, vat, payable));
        Postings postings = new Postings(accounts);
        String text = "Pago a proveedor, compra folio " + payment.folio() + (receipt.supplier() == null ? "" : ", " + receipt.supplier());
        postings.debit(SystemAccount.SUPPLIERS, payment.amountCents(), text);
        postings.credit("cash".equals(payment.method()) ? SystemAccount.CASH : SystemAccount.BANK, payment.amountCents(), text);
        long creditable = Math.max(0, movedNow - movedBefore);
        postings.debit(SystemAccount.VAT_CREDITABLE_PAID, creditable, "IVA acreditable del pago, folio " + payment.folio());
        postings.credit(SystemAccount.VAT_CREDITABLE_PENDING, creditable, "IVA acreditable del pago, folio " + payment.folio());
        return new EntryDraft(payment.day(), EntryKind.EXPENSE, EntrySource.SUPPLIER_PAYMENT, paymentId,
                text + " del " + DAY.format(payment.day()), null, null, postings.lines());
    }

    /**
     * A received purchase.
     *
     * @param payableCents what was left owed with VAT, or {@code null} when the receipt has no payable
     */
    private record Receipt(int folio, long totalCents, LocalDate day, Long payableCents, String supplier) {

        /** The VAT of the purchase: what the payable adds to the cost before VAT, never negative. */
        long vatCents() {
            return payableCents == null ? 0 : Math.max(0, payableCents - totalCents);
        }
    }

    private record SupplierPayment(long amountCents, String method, LocalDate day, int folio, Receipt receipt, long paidBefore) {
    }
}
