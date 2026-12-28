package io.github.mauriciotorrez1.pos.core.accounting;

import io.github.mauriciotorrez1.pos.core.inventory.InventoryValuation;
import java.time.LocalDate;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.EnumMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;

/**
 * Builds the entries that come from the drawer (ADR 0150, section 4): one income entry per cash cut with the sales,
 * returns, collections, drawer movements, count differences and cost of sales of its session; one journal entry per
 * revision of a cut; and one income entry per collection recorded outside any session. It only reads; {@link Journal}
 * stores what it builds.
 */
@Component
class CutEntryBuilder {

    private static final DateTimeFormatter DAY = DateTimeFormatter.ofPattern("dd/MM/yyyy");
    private static final String DAY_OF_SESSION = "COALESCE(s.business_date, (c.closed_at AT TIME ZONE 'America/Mexico_City')::date)";

    private final JdbcTemplate jdbc;
    private final InventoryValuation inventory;

    CutEntryBuilder(JdbcTemplate jdbc, InventoryValuation inventory) {
        this.jdbc = jdbc;
        this.inventory = inventory;
    }

    /**
     * Builds the entry of a cut from the records of its session.
     *
     * @param cutId    the cut
     * @param accounts the ids of the system accounts
     * @return the entry, possibly without lines when the session moved nothing
     */
    EntryDraft buildCut(UUID cutId, Map<SystemAccount, UUID> accounts) {
        CutHead cut = jdbc.queryForObject("SELECT c.session_id, " + DAY_OF_SESSION + """
                 AS day, c.expected_cash_cents, c.expected_card_cents, c.expected_transfer_cents,
                       c.counted_cash_cents, c.counted_card_cents, c.counted_transfer_cents
                FROM cash_cut c JOIN cash_session s ON s.id = c.session_id WHERE c.id = ?
                """, (row, n) -> new CutHead(row.getObject("session_id", UUID.class), row.getObject("day", LocalDate.class),
                new Counts(row.getLong("expected_cash_cents"), row.getLong("expected_card_cents"), row.getLong("expected_transfer_cents")),
                new Counts(row.getLong("counted_cash_cents"), row.getLong("counted_card_cents"), row.getLong("counted_transfer_cents"))),
                cutId);
        Postings postings = new Postings(accounts);
        postSales(postings, cut.sessionId());
        postReturns(postings, cut.sessionId());
        postCollections(postings, methodTotals(
                "SELECT method, sum(amount_cents) FROM account_entry WHERE kind = 'payment' AND cash_session_id = ? GROUP BY method",
                cut.sessionId()));
        postDrawerMovements(postings, cut.sessionId());
        postDifference(postings, cut.expected(), cut.counted(), false);
        int withoutCost = postCostOfSales(postings, cut.sessionId());
        List<EntryDraft.Line> lines = postings.lines();
        String description = "Corte de caja del " + DAY.format(cut.day()) + (lines.isEmpty() ? " (sin movimientos)" : "");
        String note = withoutCost == 0 ? null : withoutCost + (withoutCost == 1 ? " renglón vendido o devuelto no tiene costo"
                : " renglones vendidos o devueltos no tienen costo") + " conocido y no entran al costo de venta.";
        return new EntryDraft(cut.day(), EntryKind.INCOME, EntrySource.CASH_CUT, cutId, description, note, null, lines);
    }

    /**
     * Builds the entry of a revision of a cut: it reverses the difference of the previous count and posts the one of
     * the new count. The expected amounts never change (ADR 0112).
     *
     * @param revisionId the revision
     * @param accounts   the ids of the system accounts
     * @return the entry
     */
    EntryDraft buildRevision(UUID revisionId, Map<SystemAccount, UUID> accounts) {
        Revision revision = jdbc.queryForObject("""
                SELECT r.kind, (r.revised_at AT TIME ZONE 'America/Mexico_City')::date AS day, r.reason,
                       c.expected_cash_cents, c.expected_card_cents, c.expected_transfer_cents,
                       r.previous_cash_cents, r.previous_card_cents, r.previous_transfer_cents,
                       r.counted_cash_cents, r.counted_card_cents, r.counted_transfer_cents,
                """ + DAY_OF_SESSION + """
                 AS cut_day
                FROM cash_cut_revision r JOIN cash_cut c ON c.id = r.cut_id JOIN cash_session s ON s.id = c.session_id
                WHERE r.id = ?
                """, (row, n) -> new Revision(row.getString("kind"), row.getObject("day", LocalDate.class),
                row.getObject("cut_day", LocalDate.class), row.getString("reason"),
                new Counts(row.getLong("expected_cash_cents"), row.getLong("expected_card_cents"), row.getLong("expected_transfer_cents")),
                new Counts(row.getLong("previous_cash_cents"), row.getLong("previous_card_cents"), row.getLong("previous_transfer_cents")),
                new Counts(row.getLong("counted_cash_cents"), row.getLong("counted_card_cents"), row.getLong("counted_transfer_cents"))),
                revisionId);
        Postings postings = new Postings(accounts);
        postDifference(postings, revision.expected(), revision.previous(), true);
        postDifference(postings, revision.expected(), revision.counted(), false);
        String what = "redo".equals(revision.kind()) ? "Corte anulado y rehecho" : "Corte corregido";
        String description = what + " del " + DAY.format(revision.cutDay()) + ": " + revision.reason();
        return new EntryDraft(revision.day(), EntryKind.JOURNAL, EntrySource.CASH_CUT_REVISION, revisionId, description, null,
                null, postings.lines());
    }

    /**
     * Builds the entry of a payment on a customer's account recorded outside any cash session.
     *
     * @param paymentId the account entry of the payment
     * @param accounts  the ids of the system accounts
     * @return the entry
     */
    EntryDraft buildAccountPayment(UUID paymentId, Map<SystemAccount, UUID> accounts) {
        Payment payment = jdbc.queryForObject("""
                SELECT method, amount_cents, (occurred_at AT TIME ZONE 'America/Mexico_City')::date AS day
                FROM account_entry WHERE id = ? AND kind = 'payment'
                """, (row, n) -> new Payment(row.getString("method"), row.getLong("amount_cents"), row.getObject("day", LocalDate.class)),
                paymentId);
        Postings postings = new Postings(accounts);
        Map<String, Long> byMethod = new LinkedHashMap<>();
        byMethod.put(payment.method(), payment.amountCents());
        postCollections(postings, byMethod);
        return new EntryDraft(payment.day(), EntryKind.INCOME, EntrySource.ACCOUNT_PAYMENT, paymentId,
                "Cobro a cuenta de cliente del " + DAY.format(payment.day()), null, null, postings.lines());
    }

    /** The sales of the session: what came in by method, the base by rate and the VAT, split by what is still owed. */
    private void postSales(Postings postings, UUID sessionId) {
        methodTotals("""
                SELECT p.method, sum(p.amount_cents) FROM sale_payment p JOIN sale s ON s.id = p.sale_id
                WHERE s.cash_session_id = ? GROUP BY p.method ORDER BY p.method
                """, sessionId).forEach((method, cents) -> postings.debit(accountOf(method), cents, "Ventas " + labelOf(method)));
        Map<RateGroup, Long> bases = new EnumMap<>(RateGroup.class);
        jdbc.query("""
                SELECT l.tax_factor, l.tax_rate_bp, sum(l.subtotal_cents) AS base
                FROM sale_line l JOIN sale s ON s.id = l.sale_id WHERE s.cash_session_id = ?
                GROUP BY l.tax_factor, l.tax_rate_bp
                """, row -> {
            bases.merge(RateGroup.of(row.getString("tax_factor"), row.getInt("tax_rate_bp")), row.getLong("base"), Long::sum);
        }, sessionId);
        bases.forEach((group, base) -> postings.credit(group.sales(), base, "Ventas " + group.label() + " (base sin IVA)"));
        long[] vat = new long[2];
        jdbc.query("""
                SELECT s.tax_cents, s.total_cents,
                       COALESCE((SELECT sum(p.amount_cents) FROM sale_payment p WHERE p.sale_id = s.id AND p.method = 'account'), 0) AS on_account
                FROM sale s WHERE s.cash_session_id = ?
                """, row -> {
            long uncollected = Money.share(row.getLong("tax_cents"), row.getLong("on_account"), row.getLong("total_cents"));
            vat[0] += row.getLong("tax_cents") - uncollected;
            vat[1] += uncollected;
        }, sessionId);
        postings.credit(SystemAccount.VAT_COLLECTED, vat[0], "IVA de las ventas cobradas");
        postings.credit(SystemAccount.VAT_UNCOLLECTED, vat[1], "IVA de las ventas a cuenta de clientes");
    }

    /** The returns of the session: the base by rate and its VAT come back, and the refunds leave by method. */
    private void postReturns(Postings postings, UUID sessionId) {
        Map<UUID, ReturnTotals> returns = new LinkedHashMap<>();
        Map<RateGroup, Long> bases = new EnumMap<>(RateGroup.class);
        jdbc.query("""
                SELECT rl.return_id, rl.refund_cents, l.tax_cents, l.line_total_cents, l.tax_factor, l.tax_rate_bp
                FROM sale_return_line rl JOIN sale_return r ON r.id = rl.return_id JOIN sale_line l ON l.id = rl.sale_line_id
                WHERE r.cash_session_id = ?
                """, row -> {
            long refund = row.getLong("refund_cents");
            long tax = Money.share(refund, row.getLong("tax_cents"), row.getLong("line_total_cents"));
            bases.merge(RateGroup.of(row.getString("tax_factor"), row.getInt("tax_rate_bp")), refund - tax, Long::sum);
            returns.computeIfAbsent(row.getObject("return_id", UUID.class), key -> new ReturnTotals()).add(refund, tax);
        }, sessionId);
        if (returns.isEmpty()) {
            return;
        }
        jdbc.query("""
                SELECT f.return_id, f.amount_cents FROM sale_return_refund f JOIN sale_return r ON r.id = f.return_id
                WHERE r.cash_session_id = ? AND f.method = 'account'
                """, row -> {
            ReturnTotals totals = returns.get(row.getObject("return_id", UUID.class));
            if (totals != null) {
                totals.onAccount += row.getLong("amount_cents");
            }
        }, sessionId);
        bases.forEach((group, base) -> postings.debit(group.returns(), base, "Devoluciones " + group.label() + " (base sin IVA)"));
        long collected = 0;
        long uncollected = 0;
        for (ReturnTotals totals : returns.values()) {
            long owed = Money.share(totals.tax, totals.onAccount, totals.refund);
            uncollected += owed;
            collected += totals.tax - owed;
        }
        postings.debit(SystemAccount.VAT_COLLECTED, collected, "IVA de las devoluciones");
        postings.debit(SystemAccount.VAT_UNCOLLECTED, uncollected, "IVA de las devoluciones a cuenta de clientes");
        methodTotals("""
                SELECT f.method, sum(f.amount_cents) FROM sale_return_refund f JOIN sale_return r ON r.id = f.return_id
                WHERE r.cash_session_id = ? GROUP BY f.method ORDER BY f.method
                """, sessionId).forEach((method, cents) -> postings.credit(accountOf(method), cents, "Devoluciones " + labelOf(method)));
    }

    /**
     * Collections on customers' accounts: the money comes in, the customers owe less, and the VAT of what they paid
     * becomes collected in the proportion of the uncollected VAT to what customers owe (ADR 0150).
     */
    private void postCollections(Postings postings, Map<String, Long> byMethod) {
        long collected = byMethod.values().stream().mapToLong(Long::longValue).sum();
        if (collected == 0) {
            return;
        }
        long uncollectedVat = -balanceOf(SystemAccount.VAT_UNCOLLECTED, postings);
        long owed = balanceOf(SystemAccount.CUSTOMERS, postings);
        byMethod.forEach((method, cents) -> postings.debit(accountOf(method), cents, "Cobros a cuenta de clientes " + labelOf(method)));
        postings.credit(SystemAccount.CUSTOMERS, collected, "Cobros a cuenta de clientes");
        if (uncollectedVat > 0 && owed > 0) {
            long moved = collected >= owed ? uncollectedVat : Math.min(uncollectedVat, Money.share(collected, uncollectedVat, owed));
            postings.debit(SystemAccount.VAT_UNCOLLECTED, moved, "IVA de lo cobrado a cuenta de clientes");
            postings.credit(SystemAccount.VAT_COLLECTED, moved, "IVA de lo cobrado a cuenta de clientes");
        }
    }

    /** Money that entered or left the drawer, except what paid a supplier: that one is in the payment's entry. */
    private void postDrawerMovements(Postings postings, UUID sessionId) {
        methodTotals("""
                SELECT m.kind, sum(m.amount_cents) FROM cash_movement m
                WHERE m.session_id = ? AND NOT EXISTS (SELECT 1 FROM supplier_payment p WHERE p.cash_movement_id = m.id)
                GROUP BY m.kind
                """, sessionId).forEach((kind, cents) -> {
            if ("in".equals(kind)) {
                postings.debit(SystemAccount.CASH, cents, "Entradas de efectivo a la caja");
                postings.credit(SystemAccount.CASH_CLEARING, cents, "Entradas de efectivo a la caja");
            } else {
                postings.debit(SystemAccount.CASH_CLEARING, cents, "Retiros de efectivo de la caja");
                postings.credit(SystemAccount.CASH, cents, "Retiros de efectivo de la caja");
            }
        });
    }

    /**
     * Posts the difference between what was counted and what was expected, or its reversal.
     *
     * @param reverse {@code true} to undo the difference of a previous count
     */
    private static void postDifference(Postings postings, Counts expected, Counts counted, boolean reverse) {
        postOneDifference(postings, SystemAccount.CASH, counted.cash() - expected.cash(), "efectivo", reverse);
        postOneDifference(postings, SystemAccount.BANK, counted.card() - expected.card(), "tarjeta", reverse);
        postOneDifference(postings, SystemAccount.BANK, counted.transfer() - expected.transfer(), "transferencia", reverse);
    }

    private static void postOneDifference(Postings postings, SystemAccount money, long difference, String label, boolean reverse) {
        if (difference == 0) {
            return;
        }
        String prefix = reverse ? "Se anula el " : "";
        if (difference < 0) {
            String text = prefix + (reverse ? "faltante" : "Faltante") + " de " + label + " en el corte";
            long amount = reverse ? difference : -difference;
            postings.debit(SystemAccount.CASH_SHORTAGE, amount, text);
            postings.credit(money, amount, text);
        } else {
            String text = prefix + (reverse ? "sobrante" : "Sobrante") + " de " + label + " en el corte";
            long amount = reverse ? -difference : difference;
            postings.debit(money, amount, text);
            postings.credit(SystemAccount.CASH_OVERAGE, amount, text);
        }
    }

    /**
     * Posts the cost of what the session sold less what it took back, at the average cost of each sale line.
     *
     * @return how many lines had no known cost
     */
    private int postCostOfSales(Postings postings, UUID sessionId) {
        List<CostLine> sold = jdbc.query("""
                SELECT l.id AS sale_line_id, l.product_id, l.quantity_milli
                FROM sale_line l JOIN sale s ON s.id = l.sale_id WHERE s.cash_session_id = ?
                """, (row, n) -> costLine(row), sessionId);
        List<CostLine> returned = jdbc.query("""
                SELECT rl.sale_line_id, l.product_id, rl.quantity_milli
                FROM sale_return_line rl JOIN sale_return r ON r.id = rl.return_id JOIN sale_line l ON l.id = rl.sale_line_id
                WHERE r.cash_session_id = ?
                """, (row, n) -> costLine(row), sessionId);
        if (sold.isEmpty() && returned.isEmpty()) {
            return 0;
        }
        Set<UUID> products = new HashSet<>();
        sold.forEach(line -> products.add(line.productId()));
        returned.forEach(line -> products.add(line.productId()));
        Map<UUID, Long> unitCosts = inventory.unitCostOfSaleLines(products);
        int missing = 0;
        long cost = 0;
        List<CostLine> all = new ArrayList<>(sold);
        all.addAll(returned);
        for (int i = 0; i < all.size(); i++) {
            CostLine line = all.get(i);
            Long unitCost = unitCosts.get(line.saleLineId());
            if (unitCost == null) {
                missing++;
                continue;
            }
            long lineCost = Money.costCents(line.quantityMilli(), unitCost);
            cost += i < sold.size() ? lineCost : -lineCost;
        }
        postings.debit(SystemAccount.COST_OF_SALES, cost, "Costo de lo vendido menos lo devuelto");
        postings.credit(SystemAccount.INVENTORY, cost, "Costo de lo vendido menos lo devuelto");
        return missing;
    }

    /** The balance of a system account in the journal plus what this entry already posted, on its debit side. */
    private long balanceOf(SystemAccount account, Postings postings) {
        Long stored = jdbc.queryForObject("""
                SELECT COALESCE(sum(l.debit_cents - l.credit_cents), 0) FROM journal_line l
                JOIN ledger_account a ON a.id = l.account_id WHERE a.system_key = ?
                """, Long.class, account.key());
        return (stored == null ? 0 : stored) + postings.netDebit(account);
    }

    private Map<String, Long> methodTotals(String sql, UUID sessionId) {
        Map<String, Long> totals = new LinkedHashMap<>();
        jdbc.query(sql, row -> {
            totals.put(row.getString(1), row.getLong(2));
        }, sessionId);
        return totals;
    }

    private static CostLine costLine(java.sql.ResultSet row) throws java.sql.SQLException {
        return new CostLine(row.getObject("sale_line_id", UUID.class), row.getObject("product_id", UUID.class), row.getLong("quantity_milli"));
    }

    /**
     * The account a payment or refund method moves (ADR 0150): cash to the drawer, transfers and cards to the bank, the
     * customer's account to customers, a layaway to the customer's advance and points to their rebate.
     */
    static SystemAccount accountOf(String method) {
        return switch (method) {
            case "cash" -> SystemAccount.CASH;
            case "transfer", "card", "card_manual", "web" -> SystemAccount.BANK;
            case "account" -> SystemAccount.CUSTOMERS;
            case "layaway" -> SystemAccount.CUSTOMER_ADVANCES;
            case "points" -> SystemAccount.LOYALTY_POINTS;
            default -> SystemAccount.CASH_CLEARING;
        };
    }

    private static String labelOf(String method) {
        return switch (method) {
            case "cash" -> "en efectivo";
            case "transfer" -> "con transferencia";
            case "card" -> "con tarjeta";
            case "card_manual" -> "con tarjeta (terminal aparte)";
            case "account" -> "a cuenta de clientes";
            case "layaway" -> "pagadas con apartado";
            case "points" -> "pagadas con puntos";
            case "web" -> "pagadas en línea";
            default -> "(" + method + ")";
        };
    }

    private record Counts(long cash, long card, long transfer) {
    }

    private record CutHead(UUID sessionId, LocalDate day, Counts expected, Counts counted) {
    }

    private record Revision(String kind, LocalDate day, LocalDate cutDay, String reason, Counts expected, Counts previous,
                            Counts counted) {
    }

    private record Payment(String method, long amountCents, LocalDate day) {
    }

    private record CostLine(UUID saleLineId, UUID productId, long quantityMilli) {
    }

    /** What one return refunded, its VAT and how much of it went back to the customer's account. */
    private static final class ReturnTotals {

        private long refund;
        private long tax;
        private long onAccount;

        void add(long refundCents, long taxCents) {
            refund += refundCents;
            tax += taxCents;
        }
    }
}
