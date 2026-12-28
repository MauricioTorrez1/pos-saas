package io.github.mauriciotorrez1.pos.core.sales;

import io.github.mauriciotorrez1.pos.id.Uuid7;
import io.github.mauriciotorrez1.pos.money.LineTotals;
import io.github.mauriciotorrez1.pos.money.Money;
import io.github.mauriciotorrez1.pos.money.TaxFactor;
import io.github.mauriciotorrez1.pos.money.TaxRate;
import java.sql.Timestamp;
import java.time.Instant;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

/**
 * The sales of the online shop (F3-06, ADR 0165). A paid web order becomes an ordinary sale of the register of kind
 * {@code storefront}, so the reports, the branch stock, the public API and the webhooks count it as any other: its
 * lines take the stock out of the ledger of the main branch. Its VAT is split per line exactly as the register does,
 * and its only payment is the one the provider confirmed, with the provider's reference and nothing about a card.
 */
@Service
public class WebSales {

    /** The method of a payment confirmed by the provider of the online shop. */
    public static final String WEB_PAYMENT = "web";
    /** The code the register of the online shop takes, followed by a number if a register of the business already has it. */
    static final String STOREFRONT_CODE = "WEB";
    static final String STOREFRONT_NAME = "Tienda en línea";

    private final JdbcTemplate jdbc;

    WebSales(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    /**
     * What a paid web order sold.
     *
     * @param saleId the id the sale takes, a UUIDv7: the id of the order, so each order has at most one sale
     * @param completedAt when the payment was confirmed; the sale counts on that day in the zone of the registers
     * @param paymentReference the reference of the payment at its provider
     * @param lines what was sold, VAT included, in the order of the web order
     */
    public record WebSale(UUID saleId, Instant completedAt, String paymentReference, List<Line> lines) {
    }

    /**
     * One line of a web sale, as the order priced it.
     *
     * @param id the id the sale line takes, a UUIDv7: the id of the order line
     * @param productId the product
     * @param productName its name when the order was placed
     * @param unit its base unit
     * @param quantityMilli thousandths of the unit
     * @param unitPriceE4 price with VAT per unit in ten-thousandths of a peso
     * @param lineTotalCents what the buyer paid for the line, VAT included
     */
    public record Line(UUID id, UUID productId, String productName, String unit, long quantityMilli, long unitPriceE4,
            long lineTotalCents) {
    }

    /**
     * A web sale as the panel shows it.
     *
     * @param id the sale
     * @param registerCode the code of the register of the online shop, which prefixes the folio
     * @param folio the folio within that register
     * @param businessDate the day it counts on
     * @param subtotalCents the base without VAT
     * @param taxCents the VAT
     * @param totalCents what the buyer paid
     * @param lines the lines with their VAT
     * @param payments how it was paid
     */
    public record WebSaleView(UUID id, String registerCode, long folio, LocalDate businessDate, long subtotalCents,
            long taxCents, long totalCents, List<LineView> lines, List<PaymentView> payments) {
    }

    /**
     * A line of a sale with the VAT split out.
     *
     * @param productName the name it was sold under
     * @param unit its base unit
     * @param quantityMilli thousandths of the unit
     * @param unitPriceE4 price with VAT per unit in ten-thousandths of a peso
     * @param taxFactor {@code rate} or {@code exempt}
     * @param taxRateBp the rate in basis points
     * @param subtotalCents the base without VAT
     * @param taxCents the VAT
     * @param lineTotalCents the total of the line
     */
    public record LineView(String productName, String unit, long quantityMilli, long unitPriceE4, String taxFactor,
            int taxRateBp, long subtotalCents, long taxCents, long lineTotalCents) {
    }

    /**
     * A payment of a sale.
     *
     * @param method how it was paid, {@code web} for the online shop
     * @param amountCents how much
     * @param reference the reference of the provider, or {@code null}
     */
    public record PaymentView(String method, long amountCents, String reference) {
    }

    /**
     * Records a web sale once: a second call with the same sale id returns the sale already stored and writes nothing.
     * Joins the caller's transaction, which must pin the business; web sales of one business take turns, so two of
     * them never draw the same folio nor create two registers of the online shop.
     *
     * @param sale what was sold
     * @return the sale as stored
     * @throws IllegalArgumentException if the sale has no lines or a product of a line is not in the catalog
     */
    @Transactional(propagation = Propagation.MANDATORY)
    public WebSaleView record(WebSale sale) {
        if (sale.lines().isEmpty()) {
            throw new IllegalArgumentException("A web sale needs at least one line");
        }
        jdbc.queryForObject("SELECT pg_advisory_xact_lock(hashtextextended('web-sale:' || current_tenant_id(), 0))::text",
                String.class);
        Optional<WebSaleView> stored = find(sale.saleId());
        if (stored.isPresent()) {
            return stored.get();
        }
        UUID registerId = storefrontRegister();
        List<LineTotals> totals = new ArrayList<>();
        for (Line line : sale.lines()) {
            totals.add(LineTotals.fromTaxIncluded(new Money(line.lineTotalCents()), taxRateOf(line.productId())));
        }
        long subtotal = totals.stream().mapToLong(total -> total.subtotal().cents()).sum();
        long tax = totals.stream().mapToLong(total -> total.tax().cents()).sum();
        long folio = jdbc.queryForObject("SELECT coalesce(max(folio), 0) + 1 FROM sale WHERE register_id = ?", Long.class,
                registerId);
        Timestamp completedAt = Timestamp.from(sale.completedAt());
        jdbc.update("""
                INSERT INTO sale (id, op_id, register_id, folio, completed_at, business_date, subtotal_cents, tax_cents, total_cents)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """, sale.saleId(), sale.saleId(), registerId, folio, completedAt,
                sale.completedAt().atZone(SalesOperationRecorder.REGISTER_ZONE).toLocalDate(), subtotal, tax, subtotal + tax);
        for (int index = 0; index < sale.lines().size(); index++) {
            Line line = sale.lines().get(index);
            LineTotals lineTotals = totals.get(index);
            jdbc.update("""
                    INSERT INTO sale_line (id, sale_id, line_number, product_id, product_name, unit, quantity_milli,
                                           unit_price_e4, tax_factor, tax_rate_bp, subtotal_cents, tax_cents, line_total_cents)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """, line.id(), sale.saleId(), index + 1, line.productId(), line.productName(), line.unit(),
                    line.quantityMilli(), line.unitPriceE4(), lineTotals.taxRate().factor().code(), lineTotals.taxRate().bp(),
                    lineTotals.subtotal().cents(), lineTotals.tax().cents(), lineTotals.total().cents());
        }
        jdbc.update("INSERT INTO sale_payment (id, sale_id, method, amount_cents, reference) VALUES (?, ?, ?, ?, ?)",
                Uuid7.next(), sale.saleId(), WEB_PAYMENT, subtotal + tax, sale.paymentReference());
        return find(sale.saleId()).orElseThrow();
    }

    /**
     * Reads a sale of the register of the online shop.
     *
     * @param saleId the sale
     * @return the sale, or empty if it does not exist or was sold at a register with a device
     */
    @Transactional(readOnly = true)
    public Optional<WebSaleView> find(UUID saleId) {
        List<LineView> lines = jdbc.query("""
                SELECT product_name, unit, quantity_milli, unit_price_e4, tax_factor, tax_rate_bp, subtotal_cents, tax_cents,
                       line_total_cents
                  FROM sale_line WHERE sale_id = ? ORDER BY line_number
                """, (rs, row) -> new LineView(rs.getString("product_name"), rs.getString("unit"), rs.getLong("quantity_milli"),
                rs.getLong("unit_price_e4"), rs.getString("tax_factor"), rs.getInt("tax_rate_bp"), rs.getLong("subtotal_cents"),
                rs.getLong("tax_cents"), rs.getLong("line_total_cents")), saleId);
        List<PaymentView> payments = jdbc.query("SELECT method, amount_cents, reference FROM sale_payment WHERE sale_id = ? ORDER BY id",
                (rs, row) -> new PaymentView(rs.getString("method"), rs.getLong("amount_cents"), rs.getString("reference")), saleId);
        return jdbc.query("""
                SELECT s.id, r.code, s.folio, s.business_date, s.subtotal_cents, s.tax_cents, s.total_cents
                  FROM sale s JOIN register r ON r.tenant_id = s.tenant_id AND r.id = s.register_id
                 WHERE s.id = ? AND r.kind = 'storefront'
                """, (rs, row) -> new WebSaleView(rs.getObject("id", UUID.class), rs.getString("code"), rs.getLong("folio"),
                rs.getObject("business_date", LocalDate.class), rs.getLong("subtotal_cents"), rs.getLong("tax_cents"),
                rs.getLong("total_cents"), lines, payments), saleId).stream().findFirst();
    }

    /** The register of the online shop, created in the main branch with the first web sale of the business. */
    private UUID storefrontRegister() {
        List<UUID> existing = jdbc.queryForList("SELECT id FROM register WHERE kind = 'storefront'", UUID.class);
        if (!existing.isEmpty()) {
            return existing.getFirst();
        }
        UUID branch = jdbc.queryForObject("SELECT main_branch_id()", UUID.class);
        if (branch == null) {
            // A business always has a branch once it signs up; one made by hand may not, so it gets its main one.
            branch = Uuid7.next();
            jdbc.update("INSERT INTO branch (id, tenant_id, code, name, is_main) VALUES (?, current_tenant_id(), 'MATRIZ', 'Sucursal principal', true)",
                    branch);
        }
        UUID registerId = Uuid7.next();
        jdbc.update("INSERT INTO register (id, tenant_id, branch_id, code, name, kind) VALUES (?, current_tenant_id(), ?, ?, ?, 'storefront')",
                registerId, branch, freeCode(), STOREFRONT_NAME);
        return registerId;
    }

    /** {@code WEB}, or {@code WEB2}, {@code WEB3}... if a register of the business already took it. */
    private String freeCode() {
        List<String> taken = jdbc.queryForList("SELECT code FROM register WHERE code LIKE 'WEB%'", String.class);
        String code = STOREFRONT_CODE;
        for (int suffix = 2; taken.contains(code); suffix++) {
            code = STOREFRONT_CODE + suffix;
        }
        return code;
    }

    private TaxRate taxRateOf(UUID productId) {
        return jdbc.query("SELECT tax_factor, tax_rate_bp FROM product WHERE id = ?",
                        (rs, row) -> new TaxRate(TaxFactor.fromCode(rs.getString("tax_factor")), rs.getInt("tax_rate_bp")), productId)
                .stream().findFirst()
                .orElseThrow(() -> new IllegalArgumentException("The product " + productId + " is not in the catalog"));
    }
}
