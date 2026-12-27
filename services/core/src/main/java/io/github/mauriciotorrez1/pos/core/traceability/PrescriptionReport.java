package io.github.mauriciotorrez1.pos.core.traceability;

import java.time.LocalDate;
import java.time.OffsetDateTime;
import java.time.temporal.ChronoUnit;
import java.util.List;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * The sales of products that ask for a medical prescription, line by line, for the owner (F4-21, ADR 0157): what was
 * sold, to whom it was prescribed by which doctor, and whether the pharmacy kept the prescription.
 */
@Service
public class PrescriptionReport {

    /** The longest range the report reads at once. */
    public static final int MAX_DAYS = 366;

    private final JdbcTemplate jdbc;

    PrescriptionReport(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    /**
     * One line sold with its prescription.
     *
     * @param saleId         the sale
     * @param folio          the folio of the sale on its register
     * @param registerCode   the register that sold it
     * @param businessDate   the day the sale counts on
     * @param completedAt    when it was charged, in ISO 8601
     * @param productId      the product
     * @param productName    as the ticket printed it
     * @param unit           the unit of the quantity
     * @param quantityMilli  thousandths of the unit
     * @param doctorName     the doctor who wrote the prescription
     * @param doctorLicense  the professional license of the doctor
     * @param issuedOn       the day the prescription was written
     * @param folioOnRx      the folio of the prescription, or null
     * @param retained       whether the pharmacy kept it
     * @param cashierName    who sold it, or null when the register did not say
     */
    public record Line(UUID saleId, long folio, String registerCode, LocalDate businessDate, String completedAt, UUID productId,
                       String productName, String unit, long quantityMilli, String doctorName, String doctorLicense, LocalDate issuedOn,
                       String folioOnRx, boolean retained, String cashierName) {
    }

    /**
     * Lists the lines sold with a prescription over a range of business days, newest first.
     *
     * @param from the first day
     * @param to   the last day, not before the first and at most 366 days after it
     * @return up to 5000 lines
     * @throws IllegalArgumentException if the range is backwards or too long
     */
    @Transactional(readOnly = true)
    public List<Line> between(LocalDate from, LocalDate to) {
        if (to.isBefore(from) || ChronoUnit.DAYS.between(from, to) >= MAX_DAYS) {
            throw new IllegalArgumentException("the range must go forward and last at most " + MAX_DAYS + " days");
        }
        return jdbc.query("""
                SELECT s.id AS sale_id, s.folio, r.code AS register_code, d.business_day, s.completed_at, l.product_id, l.product_name,
                       l.unit, l.quantity_milli, p.doctor_name, p.doctor_license, p.issued_on, p.folio AS rx_folio, p.retained,
                       u.display_name AS cashier_name
                FROM sale_line_prescription p
                JOIN sale_line l ON l.tenant_id = p.tenant_id AND l.id = p.sale_line_id
                JOIN sale s ON s.tenant_id = p.tenant_id AND s.id = p.sale_id
                JOIN register r ON r.tenant_id = s.tenant_id AND r.id = s.register_id
                LEFT JOIN app_user u ON u.tenant_id = s.tenant_id AND u.id = s.cashier_id
                CROSS JOIN LATERAL (SELECT coalesce(s.business_date, (s.completed_at AT TIME ZONE 'America/Mexico_City')::date) AS business_day) d
                WHERE d.business_day BETWEEN ? AND ?
                ORDER BY s.completed_at DESC, l.line_number
                LIMIT 5000
                """, (rs, row) -> new Line(rs.getObject("sale_id", UUID.class), rs.getLong("folio"), rs.getString("register_code"),
                rs.getObject("business_day", LocalDate.class), rs.getObject("completed_at", OffsetDateTime.class).toInstant().toString(),
                rs.getObject("product_id", UUID.class), rs.getString("product_name"), rs.getString("unit"), rs.getLong("quantity_milli"),
                rs.getString("doctor_name"), rs.getString("doctor_license"), rs.getObject("issued_on", LocalDate.class),
                rs.getString("rx_folio"), rs.getBoolean("retained"), rs.getString("cashier_name")), from, to);
    }
}
