package io.github.mauriciotorrez1.pos.core.accounting;

import java.time.LocalDate;
import java.time.YearMonth;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * The files the accountant imports (ADR 0150, section 9): CSV of the entries, the trial balance and the VAT, and the SAT
 * XML of the chart of accounts and the monthly trial balance, version 1.3 of Anexo 24, unsigned.
 */
@Service
public class AccountingExports {

    /** Byte order mark, so Excel opens the CSV as UTF-8. */
    private static final String BOM = "\uFEFF";
    private static final String CATALOG_NS = "http://www.sat.gob.mx/esquemas/ContabilidadE/1_3/CatalogoCuentas";
    private static final String BALANCE_NS = "http://www.sat.gob.mx/esquemas/ContabilidadE/1_3/BalanzaComprobacion";

    private final Journal journal;
    private final ChartOfAccounts chart;
    private final AccountingReports reports;
    private final AccountingSettings settings;

    AccountingExports(Journal journal, ChartOfAccounts chart, AccountingReports reports, AccountingSettings settings) {
        this.journal = journal;
        this.chart = chart;
        this.reports = reports;
        this.settings = settings;
    }

    /**
     * Writes every line of the entries of a range of days, one row per line.
     *
     * @param from the first day
     * @param to   the last day, included
     * @return the CSV text
     */
    @Transactional(readOnly = true)
    public String entriesCsv(LocalDate from, LocalDate to) {
        StringBuilder csv = new StringBuilder(BOM).append(
                "poliza,fecha,tipo,concepto,renglon,cuenta,codigo_agrupador,nombre_cuenta,cargo,abono,descripcion\r\n");
        for (JournalEntry entry : journal.list(from, to)) {
            for (JournalEntry.Line line : entry.lines()) {
                row(csv, String.valueOf(entry.number()), entry.date().toString(), kindLabel(entry.kind()), entry.description(),
                        String.valueOf(line.number()), line.accountNumber(), line.satCode(), line.accountName(),
                        Money.pesos(line.debitCents()), Money.pesos(line.creditCents()), line.description());
            }
        }
        return csv.toString();
    }

    /**
     * Writes the trial balance of a range of days.
     *
     * @param from the first day
     * @param to   the last day, included
     * @return the CSV text
     */
    @Transactional
    public String trialBalanceCsv(LocalDate from, LocalDate to) {
        TrialBalance balance = reports.trialBalance(from, to);
        StringBuilder csv = new StringBuilder(BOM).append(
                "cuenta,codigo_agrupador,nombre,nivel,naturaleza,saldo_inicial,cargos,abonos,saldo_final\r\n");
        for (TrialBalance.Row row : balance.rows()) {
            row(csv, row.number(), row.satCode(), row.name(), String.valueOf(row.level()), row.nature(),
                    Money.pesos(row.openingCents()), Money.pesos(row.debitCents()), Money.pesos(row.creditCents()),
                    Money.pesos(row.closingCents()));
        }
        row(csv, "", "", "Totales", "", "", "", Money.pesos(balance.debitCents()), Money.pesos(balance.creditCents()), "");
        return csv.toString();
    }

    /**
     * Writes the VAT summary of a range of days as concept and amount rows.
     *
     * @param from the first day
     * @param to   the last day, included
     * @return the CSV text
     */
    @Transactional
    public String vatSummaryCsv(LocalDate from, LocalDate to) {
        VatSummary vat = reports.vatSummary(from, to);
        StringBuilder csv = new StringBuilder(BOM).append("concepto,importe\r\n");
        for (VatSummary.Base base : vat.bases()) {
            row(csv, "Base de ventas netas " + base.rate(), Money.pesos(base.netCents()));
        }
        row(csv, "IVA trasladado cobrado", Money.pesos(vat.collectedCents()));
        row(csv, "IVA trasladado no cobrado del periodo", Money.pesos(vat.uncollectedCents()));
        row(csv, "IVA trasladado no cobrado al cierre", Money.pesos(vat.uncollectedBalanceCents()));
        row(csv, "IVA acreditable pagado", Money.pesos(vat.creditablePaidCents()));
        row(csv, "IVA acreditable pendiente de pago al cierre", Money.pesos(vat.creditablePendingCents()));
        row(csv, vat.payableCents() >= 0 ? "IVA a cargo" : "IVA a favor", Money.pesos(Math.abs(vat.payableCents())));
        return csv.toString();
    }

    /**
     * Writes the chart of accounts as the SAT XML {@code CatalogoCuentas} 1.3.
     *
     * @param month the month the chart is sent for
     * @return the XML text
     * @throws AccountingRequestException if the business has no RFC yet
     */
    @Transactional
    public String catalogXml(YearMonth month) {
        String rfc = requireRfc();
        List<LedgerAccount> accounts = chart.list();
        Map<UUID, String> numbers = new HashMap<>();
        accounts.forEach(account -> numbers.put(account.id(), account.number()));
        StringBuilder xml = new StringBuilder("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n")
                .append("<catalogocuentas:Catalogo xmlns:catalogocuentas=\"").append(CATALOG_NS)
                .append("\" xmlns:xsi=\"http://www.w3.org/2001/XMLSchema-instance\" xsi:schemaLocation=\"").append(CATALOG_NS)
                .append(' ').append(CATALOG_NS).append("/CatalogoCuentas_1_3.xsd\" Version=\"1.3\" RFC=\"").append(escape(rfc))
                .append("\" Mes=\"").append(twoDigits(month.getMonthValue())).append("\" Anio=\"").append(month.getYear()).append("\">\n");
        for (LedgerAccount account : accounts) {
            xml.append("  <catalogocuentas:Ctas CodAgrup=\"").append(account.satCode()).append("\" NumCta=\"")
                    .append(escape(account.number())).append("\" Desc=\"").append(escape(account.name())).append('"');
            if (account.parentId() != null) {
                xml.append(" SubCtaDe=\"").append(escape(numbers.get(account.parentId()))).append('"');
            }
            xml.append(" Nivel=\"").append(account.level()).append("\" Natur=\"").append(account.nature()).append("\"/>\n");
        }
        return xml.append("</catalogocuentas:Catalogo>\n").toString();
    }

    /**
     * Writes the trial balance of a month as the SAT XML {@code BalanzaComprobacion} 1.3.
     *
     * @param month      the month
     * @param kind       {@code N} for the normal one, {@code C} for a complementary one
     * @param modifiedOn the day the accounting was changed, required for a complementary one
     * @return the XML text
     * @throws AccountingRequestException if the business has no RFC, or the kind or the day are wrong
     */
    @Transactional
    public String trialBalanceXml(YearMonth month, String kind, LocalDate modifiedOn) {
        String rfc = requireRfc();
        if (!"N".equals(kind) && !"C".equals(kind)) {
            throw new AccountingRequestException("kind must be N (normal) or C (complementaria).");
        }
        if ("C".equals(kind) && modifiedOn == null) {
            throw new AccountingRequestException("A complementary trial balance needs modifiedOn, the day the accounting changed.");
        }
        TrialBalance balance = reports.trialBalance(month.atDay(1), month.atEndOfMonth());
        StringBuilder xml = new StringBuilder("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n")
                .append("<BCE:Balanza xmlns:BCE=\"").append(BALANCE_NS)
                .append("\" xmlns:xsi=\"http://www.w3.org/2001/XMLSchema-instance\" xsi:schemaLocation=\"").append(BALANCE_NS)
                .append(' ').append(BALANCE_NS).append("/BalanzaComprobacion_1_3.xsd\" Version=\"1.3\" RFC=\"").append(escape(rfc))
                .append("\" Mes=\"").append(twoDigits(month.getMonthValue())).append("\" Anio=\"").append(month.getYear())
                .append("\" TipoEnvio=\"").append(kind).append('"');
        if ("C".equals(kind)) {
            xml.append(" FechaModBal=\"").append(modifiedOn).append('"');
        }
        xml.append(">\n");
        for (TrialBalance.Row row : balance.rows()) {
            xml.append("  <BCE:Ctas NumCta=\"").append(escape(row.number())).append("\" SaldoIni=\"").append(Money.pesos(row.openingCents()))
                    .append("\" Debe=\"").append(Money.pesos(row.debitCents())).append("\" Haber=\"").append(Money.pesos(row.creditCents()))
                    .append("\" SaldoFin=\"").append(Money.pesos(row.closingCents())).append("\"/>\n");
        }
        return xml.append("</BCE:Balanza>\n").toString();
    }

    private String requireRfc() {
        String rfc = settings.rfc();
        if (rfc == null) {
            throw new AccountingRequestException("The SAT files need the RFC of the business: save it in «Exportar» first.");
        }
        return rfc;
    }

    private static String kindLabel(String kind) {
        return switch (kind) {
            case "income" -> "Ingresos";
            case "expense" -> "Egresos";
            default -> "Diario";
        };
    }

    private static String twoDigits(int value) {
        return value < 10 ? "0" + value : String.valueOf(value);
    }

    /** Appends one CSV row; fields with a comma, a quote or a line break are quoted (RFC 4180). */
    private static void row(StringBuilder csv, String... fields) {
        for (int i = 0; i < fields.length; i++) {
            if (i > 0) {
                csv.append(',');
            }
            String field = fields[i] == null ? "" : fields[i];
            // A leading =, +, - or @ would run as a formula in a spreadsheet; amounts are written by the code, not typed.
            if (!field.isEmpty() && "=+@".indexOf(field.charAt(0)) >= 0) {
                field = "'" + field;
            }
            if (field.indexOf(',') >= 0 || field.indexOf('"') >= 0 || field.indexOf('\n') >= 0 || field.indexOf('\r') >= 0) {
                field = '"' + field.replace("\"", "\"\"") + '"';
            }
            csv.append(field);
        }
        csv.append("\r\n");
    }

    private static String escape(String text) {
        return text.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace("\"", "&quot;").replace("'", "&apos;");
    }
}
