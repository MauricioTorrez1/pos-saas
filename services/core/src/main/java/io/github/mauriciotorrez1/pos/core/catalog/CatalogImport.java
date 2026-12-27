package io.github.mauriciotorrez1.pos.core.catalog;

import io.github.mauriciotorrez1.pos.core.reporting.AuditEntry;
import io.github.mauriciotorrez1.pos.core.reporting.AuditLog;
import io.github.mauriciotorrez1.pos.core.tenancy.LimitedResource;
import io.github.mauriciotorrez1.pos.core.tenancy.PlanLimits;
import io.github.mauriciotorrez1.pos.id.Uuid7;
import io.github.mauriciotorrez1.pos.money.MoneyException;
import io.github.mauriciotorrez1.pos.money.TaxRate;
import io.github.mauriciotorrez1.pos.money.Unit;
import io.github.mauriciotorrez1.pos.money.UnitPrice;
import java.nio.charset.StandardCharsets;
import java.text.Normalizer;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * Loads products from a CSV file, such as the one Eleventa exports (RF-005, ADR 0062), or from a sheet of an Excel
 * workbook (F4-12, ADR 0140). Each row is checked and saved on its own, so two bad rows out of a thousand leave 998 products and a report of the two. A product is known by its
 * code: loading the same file again creates nothing new.
 */
@Service
public class CatalogImport {

    /** A file with more rows than this is not a catalog of a store, and is refused before anything is read. */
    static final int MAX_ROWS = 20_000;

    private static final Map<String, List<String>> TITLES = Map.of(
            "code", List.of("codigo", "codigo del producto", "codigo de producto", "codigo de barras", "clave", "sku",
                    "barcode", "codigo barras"),
            "name", List.of("descripcion", "producto", "nombre", "nombre del producto", "articulo",
                    "descripcion del producto"),
            "price", List.of("precio venta", "precio de venta", "precio publico", "precio 1", "precio"),
            "unit", List.of("unidad", "tipo de venta", "unidad de medida", "u/m"),
            "tax", List.of("iva", "impuesto", "tasa de iva"),
            "satProductKey", List.of("clave sat", "clave producto sat", "claveprodserv", "clave sat del producto"),
            "satUnitKey", List.of("clave unidad sat", "clave de unidad sat", "claveunidad", "unidad sat"));

    /** Columns that belong to the ledger of the register, not to the catalog of the server: read, and left out. */
    private static final Set<String> NOT_LOADED = Set.of("costo con iva", "costo sin iva", "costo", "precio costo",
            "precio de costo", "existencia", "existencias", "inventario", "cantidad", "stock");

    private static final Map<String, Unit> UNITS = Map.ofEntries(
            Map.entry("pieza", Unit.PIECE), Map.entry("piezas", Unit.PIECE), Map.entry("pza", Unit.PIECE),
            Map.entry("pz", Unit.PIECE), Map.entry("unidad", Unit.PIECE), Map.entry("unitario", Unit.PIECE),
            Map.entry("kg", Unit.KILOGRAM), Map.entry("kilo", Unit.KILOGRAM), Map.entry("kilos", Unit.KILOGRAM),
            Map.entry("kilogramo", Unit.KILOGRAM), Map.entry("granel", Unit.KILOGRAM),
            Map.entry("m", Unit.METER), Map.entry("mt", Unit.METER), Map.entry("mts", Unit.METER),
            Map.entry("metro", Unit.METER), Map.entry("metros", Unit.METER),
            Map.entry("l", Unit.LITER), Map.entry("lt", Unit.LITER), Map.entry("lts", Unit.LITER),
            Map.entry("litro", Unit.LITER), Map.entry("litros", Unit.LITER));

    private final ProductCatalog catalog;
    private final SatCatalog sat;
    private final AuditLog auditLog;
    private final TransactionTemplate transaction;
    private final PlanLimits plans;

    CatalogImport(ProductCatalog catalog, SatCatalog sat, AuditLog auditLog, TransactionTemplate transaction,
                  PlanLimits plans) {
        this.plans = plans;
        this.catalog = catalog;
        this.sat = sat;
        this.auditLog = auditLog;
        this.transaction = transaction;
    }

    /** Rows with something written that a sheet shows before the owner picks its columns. */
    static final int PREVIEW_ROWS = 6;

    /** The fields of a product that a column of the file can fill, in the order the panel shows them. */
    public static final List<String> FIELDS = List.of("code", "name", "price", "unit", "tax", "satProductKey",
            "satUnitKey");

    private static final Set<String> REQUIRED = Set.of("code", "name", "price");

    /**
     * One row of the file, already as text.
     *
     * @param line  the line of the CSV or the row number of the sheet, as the owner sees it
     * @param cells the text of each column, from the first
     */
    public record SourceRow(int line, List<String> cells) {
    }

    /**
     * One sheet of a workbook, for the owner to pick it and say which column is which.
     *
     * @param name      the name of the sheet on its tab
     * @param hidden    whether the sheet is hidden in Excel
     * @param rows      the first rows with something written, the titles first
     * @param suggested the column of each field found by its title, by the names of {@link #FIELDS}
     */
    public record SheetPreview(String name, boolean hidden, List<SourceRow> rows, Map<String, Integer> suggested) {
    }

    /** A row that was not loaded, with the line of the file and why, in Spanish for the owner. */
    public record RowError(int line, String reason) {
    }

    /**
     * What an import did.
     *
     * @param rowsRead       the rows of the file, without the titles
     * @param created        the products that were created, or that would be on a dry run
     * @param alreadyThere   the rows whose code already belongs to a product, which were left as they are
     * @param pricesSkipped  the products created without their price, because who imported may not set prices
     * @param invalid        the rows that were not loaded
     * @param ignoredColumns the titles of the file that the catalog of the server does not keep
     * @param dryRun         whether nothing was saved
     */
    public record Report(int rowsRead, int created, int alreadyThere, int pricesSkipped, List<RowError> invalid,
                         List<String> ignoredColumns, boolean dryRun) {
    }

    /** Thrown when the file cannot be read at all: it is empty, too long, or lacks a required column. */
    public static final class UnreadableFileException extends RuntimeException {
        /** @param message why the file cannot be read, in Spanish for the owner */
        public UnreadableFileException(String message) {
            super(message);
        }

        /**
         * @param message why the file cannot be read, in Spanish for the owner
         * @param cause   what the reader found, for the logs
         */
        public UnreadableFileException(String message, Throwable cause) {
            super(message, cause);
        }
    }

    /**
     * Loads the products of a CSV file.
     *
     * @param actorId      who imports, for the audit entries
     * @param maySetPrices whether that person may set prices (RF-008); if not, the products are created without one
     * @param csv          the text of the file, with the titles in its first row
     * @param dryRun       whether to only check the file and say what would happen
     * @return what was loaded and what was not
     * @throws UnreadableFileException if the file is empty, too long, or lacks the code, the name or the price
     */
    public Report load(UUID actorId, boolean maySetPrices, String csv, boolean dryRun) {
        List<List<String>> parsed = CsvTable.parse(csv);
        List<SourceRow> table = new ArrayList<>(parsed.size());
        for (int index = 0; index < parsed.size(); index++) {
            table.add(new SourceRow(index + 1, parsed.get(index)));
        }
        if (table.size() - 1 > MAX_ROWS) {
            throw new UnreadableFileException("El archivo trae más de " + MAX_ROWS + " filas. Divídelo en partes.");
        }
        return loadRows(actorId, maySetPrices, table, null, dryRun);
    }

    /**
     * Lists the sheets of an Excel workbook with their first rows and the columns their titles suggest, so the owner
     * can pick the sheet and check the columns before anything is loaded.
     *
     * @param workbook the bytes of the {@code .xlsx} file
     * @return the sheets, in the order of their tabs
     * @throws UnreadableFileException if the file is not a safe {@code .xlsx} (ADR 0140)
     */
    public List<SheetPreview> previewWorkbook(byte[] workbook) {
        return CatalogWorkbook.preview(workbook, PREVIEW_ROWS, CatalogWorkbook.Limits.DEFAULT).stream()
                .map(sheet -> new SheetPreview(sheet.name(), sheet.hidden(), sheet.rows(),
                        sheet.rows().isEmpty() ? Map.of() : Map.copyOf(columnsByTitle(sheet.rows().get(0).cells()))))
                .toList();
    }

    /**
     * Loads the products of one sheet of an Excel workbook, with the same checks and report as a CSV file. The line
     * of each row in the report is its row number in Excel.
     *
     * @param actorId      who imports, for the audit entries
     * @param maySetPrices whether that person may set prices (RF-008)
     * @param workbook     the bytes of the {@code .xlsx} file
     * @param sheet        the name of the sheet; its first row with something written holds the titles
     * @param columns      the column of each field, by the names of {@link #FIELDS}; empty to find them by title
     * @param dryRun       whether to only check the sheet and say what would happen
     * @return what was loaded and what was not
     * @throws UnreadableFileException if the file is not a safe {@code .xlsx}, lacks the sheet, has too many rows or
     *                                 the columns do not name the code, the name and the price
     */
    public Report loadWorkbook(UUID actorId, boolean maySetPrices, byte[] workbook, String sheet,
                               Map<String, Integer> columns, boolean dryRun) {
        List<SourceRow> table = CatalogWorkbook.readSheet(workbook, sheet, MAX_ROWS, CatalogWorkbook.Limits.DEFAULT);
        return loadRows(actorId, maySetPrices, table, columns.isEmpty() ? null : columns, dryRun);
    }

    private Report loadRows(UUID actorId, boolean maySetPrices, List<SourceRow> table, Map<String, Integer> chosen,
                            boolean dryRun) {
        if (!dryRun) {
            // The plan counts products (ADR 0156): an import that does not fit is refused before it writes anything.
            int wouldCreate = loadRows(actorId, maySetPrices, table, chosen, true).created();
            if (wouldCreate > 0) {
                transaction.executeWithoutResult(status -> plans.requireRoomFor(LimitedResource.PRODUCTS, wouldCreate));
            }
        }
        if (table.isEmpty()) {
            throw new UnreadableFileException("El archivo está vacío.");
        }
        List<String> titles = table.get(0).cells();
        Map<String, Integer> columns = chosen == null ? columnsByTitle(titles) : checkedColumns(chosen, titles.size());
        if (!columns.keySet().containsAll(REQUIRED)) {
            throw new UnreadableFileException("Faltan columnas en la primera fila. Escribe los títulos así: "
                    + "Código del producto, Nombre del producto, Precio de venta.");
        }
        List<String> ignored = new ArrayList<>();
        for (int index = 0; index < titles.size(); index++) {
            if (NOT_LOADED.contains(normalize(titles.get(index))) && !columns.containsValue(index)) {
                ignored.add(titles.get(index));
            }
        }

        int created = 0;
        int alreadyThere = 0;
        int pricesSkipped = 0;
        List<RowError> invalid = new ArrayList<>();
        Set<String> seen = new HashSet<>();
        for (int index = 1; index < table.size(); index++) {
            int line = table.get(index).line();
            List<String> row = table.get(index).cells();
            String code = cell(row, columns.get("code"));
            try {
                NewProduct product = read(row, columns, maySetPrices);
                if (!seen.add(code)) {
                    invalid.add(new RowError(line, "El código " + code + " está repetido en el archivo. Solo se carga la primera vez."));
                } else if (catalog.findByCode(code).isPresent()) {
                    alreadyThere++;
                } else {
                    if (!dryRun && catalog.create(actorId, product).replayed()) {
                        alreadyThere++;
                        continue;
                    }
                    created++;
                    if (!maySetPrices) {
                        pricesSkipped++;
                    }
                }
            } catch (InvalidProductException | MoneyException | IllegalArgumentException e) {
                invalid.add(new RowError(line, describe(e)));
            } catch (DuplicateCodeException e) {
                alreadyThere++;
            }
        }
        Report report = new Report(table.size() - 1, created, alreadyThere, pricesSkipped, List.copyOf(invalid),
                List.copyOf(ignored), dryRun);
        if (!dryRun && created > 0) {
            transaction.executeWithoutResult(status -> auditLog.record(new AuditEntry(actorId, "catalog.imported",
                    "catalog_import", Uuid7.next(), null, "{\"rows\":" + report.rowsRead() + ",\"created\":"
                    + report.created() + ",\"alreadyThere\":" + report.alreadyThere() + ",\"invalid\":"
                    + report.invalid().size() + "}")));
        }
        return report;
    }

    /** Finds each field by the title of its column; the first column with a known title wins. */
    private static Map<String, Integer> columnsByTitle(List<String> titles) {
        List<String> header = titles.stream().map(CatalogImport::normalize).toList();
        Map<String, Integer> columns = new HashMap<>();
        TITLES.forEach((field, aliases) -> {
            for (int index = 0; index < header.size(); index++) {
                if (aliases.contains(header.get(index))) {
                    columns.putIfAbsent(field, index);
                }
            }
        });
        return columns;
    }

    /** Checks the columns the owner picked: known fields, columns that exist, and no column used twice. */
    private static Map<String, Integer> checkedColumns(Map<String, Integer> chosen, int width) {
        Set<Integer> used = new HashSet<>();
        for (Map.Entry<String, Integer> entry : chosen.entrySet()) {
            if (!FIELDS.contains(entry.getKey())) {
                throw new UnreadableFileException("No se conoce el campo «" + entry.getKey() + "».");
            }
            if (entry.getValue() < 0 || entry.getValue() >= width) {
                throw new UnreadableFileException("La columna elegida para «" + entry.getKey()
                        + "» no tiene título en la primera fila de la hoja.");
            }
            if (!used.add(entry.getValue())) {
                throw new UnreadableFileException("Elegiste la misma columna para dos campos. Cada columna llena un solo campo.");
            }
        }
        return chosen;
    }

    private NewProduct read(List<String> row, Map<String, Integer> columns, boolean maySetPrices) {
        String code = cell(row, columns.get("code"));
        if (code.isEmpty()) {
            throw new IllegalArgumentException("El código está vacío.");
        }
        String name = ProductRules.name(cell(row, columns.get("name")));
        String unitText = normalize(cell(row, columns.get("unit")));
        Unit unit = unitText.isEmpty() ? Unit.PIECE : UNITS.get(unitText);
        if (unit == null) {
            throw new IllegalArgumentException("No se entiende la unidad «" + cell(row, columns.get("unit")) + "».");
        }
        String priceText = cell(row, columns.get("price")).replaceAll("[\\s$,]", "");
        UnitPrice price = UnitPrice.parse(priceText);
        if (price.e4() <= 0) {
            throw new IllegalArgumentException("El precio de venta debe ser mayor que cero.");
        }
        TaxRate tax = ProductRules.tax(readTax(cell(row, columns.get("tax"))));
        String satProductKey = cell(row, columns.get("satProductKey"));
        String satUnitKey = cell(row, columns.get("satUnitKey"));
        List<ProductCode> codes = ProductRules.codes(List.of(new ProductCode(code, CodeKind.BARCODE)));
        return new NewProduct(idempotencyKeyOf(code), name, ProductStatus.ACTIVE, unit, codes, List.of(),
                maySetPrices ? price : null, tax,
                satProductKey.isEmpty() ? null : sat.requireProductKey(satProductKey),
                satUnitKey.isEmpty() ? null : sat.requireUnitKey(satUnitKey));
    }

    /** The same code always gives the same key, so a file loaded twice at the same time creates each product once. */
    private static UUID idempotencyKeyOf(String code) {
        return UUID.nameUUIDFromBytes(("catalog-import:" + code).getBytes(StandardCharsets.UTF_8));
    }

    private static TaxRate readTax(String text) {
        String value = normalize(text).replace("%", "").strip();
        if (value.isEmpty()) {
            return TaxRate.of(ProductRules.STANDARD_RATE_BP);
        }
        if (value.equals("exento")) {
            return TaxRate.EXEMPT;
        }
        try {
            return TaxRate.of(new java.math.BigDecimal(value).movePointRight(2).intValueExact());
        } catch (ArithmeticException | NumberFormatException e) {
            throw new IllegalArgumentException("No se entiende el IVA «" + text + "». Usa 16, 8, 0 o exento.");
        }
    }

    private static String describe(RuntimeException e) {
        if (e instanceof MoneyException) {
            return "El precio de venta no es un número válido: usa hasta 4 decimales, sin letras.";
        }
        return e.getMessage() == null ? "La fila no es válida." : e.getMessage();
    }

    private static String cell(List<String> row, Integer column) {
        return column == null || column >= row.size() ? "" : row.get(column).strip();
    }

    private static String normalize(String text) {
        return Normalizer.normalize(text, Normalizer.Form.NFD).replaceAll("\\p{M}", "").toLowerCase(Locale.ROOT)
                .replaceAll("\\s+", " ").strip();
    }
}
