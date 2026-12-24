package io.github.mauriciotorrez1.pos.core.catalog;

import io.github.mauriciotorrez1.pos.core.catalog.CatalogImport.SourceRow;
import io.github.mauriciotorrez1.pos.core.catalog.CatalogImport.UnreadableFileException;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.UncheckedIOException;
import java.math.BigDecimal;
import java.math.MathContext;
import java.math.RoundingMode;
import java.nio.charset.StandardCharsets;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.Iterator;
import java.util.List;
import java.util.Locale;
import java.util.stream.Stream;
import org.apache.commons.compress.archivers.zip.ZipArchiveEntry;
import org.apache.commons.compress.archivers.zip.ZipFile;
import org.apache.commons.compress.utils.SeekableInMemoryByteChannel;
import org.dhatim.fastexcel.reader.Cell;
import org.dhatim.fastexcel.reader.ExcelReaderException;
import org.dhatim.fastexcel.reader.ReadableWorkbook;
import org.dhatim.fastexcel.reader.ReadingOptions;
import org.dhatim.fastexcel.reader.Row;
import org.dhatim.fastexcel.reader.Sheet;
import org.dhatim.fastexcel.reader.SheetVisibility;

/**
 * Reads the rows of an Excel {@code .xlsx} workbook as text, for the catalog import (F4-12, ADR 0140).
 *
 * <p>An {@code .xlsx} is a ZIP of XML files, so before the reader sees it the whole ZIP is unpacked once, counting
 * bytes, with the same ZIP library and the same in-memory view the reader uses: a file that unpacks to too much (a
 * "zip bomb"), carries macros or links to other workbooks, or declares a DTD is refused. Formulas are never evaluated:
 * a cell keeps the value Excel saved the last time it calculated it.
 *
 * <p>Numbers are read from the text of the file into {@link BigDecimal}, never into {@code double}, and rounded to the
 * 15 significant digits Excel itself keeps, so a price that Excel stored as {@code 19.989999999999998} reads as
 * {@code 19.99}. A code written as text keeps its leading zeros; a code stored as a number with a format of zeros,
 * such as {@code 0000000000000}, gets them back.
 */
final class CatalogWorkbook {

    /** Excel keeps 15 significant digits; anything after them is noise of binary floating point. */
    private static final MathContext EXCEL_DIGITS = new MathContext(15, RoundingMode.HALF_UP);
    private static final int SIGNATURE_BYTES = 8;
    private static final int PROLOG_BYTES = 4_096;
    private static final String CONTENT_TYPES = "[content_types].xml";
    private static final int CONTENT_TYPES_BYTES = 1_000_000;
    /** Below this size an entry is never called a bomb, whatever its ratio: tiny XML compresses very well. */
    private static final long RATIO_FLOOR_BYTES = 1_000_000;
    private static final LocalDate EPOCH_1900 = LocalDate.of(1899, 12, 30);
    private static final LocalDate EPOCH_1904 = LocalDate.of(1904, 1, 1);

    /**
     * How much a workbook may weigh.
     *
     * @param maxFileBytes     the file as uploaded
     * @param maxUnpackedBytes all its parts once unpacked
     * @param maxEntries       how many parts the ZIP may have
     * @param maxRatio         how many times bigger than its compressed size a large part may be
     * @param maxColumns       columns read per row; the rest are left out
     */
    record Limits(int maxFileBytes, long maxUnpackedBytes, int maxEntries, int maxRatio, int maxColumns) {

        /** Ample for the catalog of a store: 20,000 products take about 1 MB as .xlsx. */
        static final Limits DEFAULT = new Limits(5 * 1024 * 1024, 64L * 1024 * 1024, 2_000, 100, 60);
    }

    /**
     * The first rows of one sheet, for the owner to pick the sheet and its columns.
     *
     * @param name   the name of the sheet, as Excel shows it on its tab
     * @param hidden whether the sheet is hidden in Excel
     * @param rows   its first rows with something written, the titles first
     */
    record SheetPreview(String name, boolean hidden, List<SourceRow> rows) {
    }

    private CatalogWorkbook() {
    }

    /**
     * Lists the sheets of a workbook with their first rows.
     *
     * @param file   the bytes of the {@code .xlsx}
     * @param rows   how many rows with something written to read from each sheet
     * @param limits how much the file may weigh
     * @return the sheets, in the order of their tabs
     * @throws UnreadableFileException if the file is not a safe {@code .xlsx}
     */
    static List<SheetPreview> preview(byte[] file, int rows, Limits limits) {
        boolean styled = inspect(file, limits);
        try (ReadableWorkbook workbook = open(file, styled)) {
            List<SheetPreview> sheets = new ArrayList<>();
            for (Sheet sheet : workbook.getSheets().toList()) {
                sheets.add(new SheetPreview(sheet.getName(), sheet.getVisibility() != SheetVisibility.VISIBLE,
                        readRows(workbook, sheet, rows, Integer.MAX_VALUE, limits)));
            }
            return List.copyOf(sheets);
        } catch (IOException | UncheckedIOException | ExcelReaderException e) {
            throw broken(e);
        }
    }

    /**
     * Reads every row of one sheet.
     *
     * @param file      the bytes of the {@code .xlsx}
     * @param sheetName the name of the sheet, as {@link #preview} gave it
     * @param maxRows   rows with something written allowed after the titles
     * @param limits    how much the file may weigh
     * @return the rows with something written, the titles first, each with its row number in Excel
     * @throws UnreadableFileException if the file is not a safe {@code .xlsx}, lacks the sheet or has too many rows
     */
    static List<SourceRow> readSheet(byte[] file, String sheetName, int maxRows, Limits limits) {
        boolean styled = inspect(file, limits);
        try (ReadableWorkbook workbook = open(file, styled)) {
            Sheet sheet = workbook.findSheet(sheetName)
                    .orElseThrow(() -> new UnreadableFileException("El archivo no tiene una hoja llamada «" + sheetName + "»."));
            return readRows(workbook, sheet, maxRows + 1, maxRows + 1, limits);
        } catch (IOException | UncheckedIOException | ExcelReaderException e) {
            throw broken(e);
        }
    }

    /** Number formats are read only when the workbook has them: some programs that export to .xlsx write none. */
    private static ReadableWorkbook open(byte[] file, boolean styled) throws IOException {
        return new ReadableWorkbook(new ByteArrayInputStream(file), new ReadingOptions(styled, false));
    }

    /**
     * Streams a sheet and keeps the rows with something written.
     *
     * @param wanted  stop quietly after this many rows
     * @param allowed refuse the file when it has more than this many rows; checked by reading one row past it
     */
    private static List<SourceRow> readRows(ReadableWorkbook workbook, Sheet sheet, int wanted, int allowed, Limits limits)
            throws IOException {
        List<SourceRow> rows = new ArrayList<>();
        try (Stream<Row> stream = sheet.openStream()) {
            Iterator<Row> iterator = stream.iterator();
            while (iterator.hasNext() && rows.size() < wanted) {
                SourceRow row = textOf(workbook, iterator.next(), limits.maxColumns());
                if (row.cells().stream().anyMatch(value -> !value.isBlank())) {
                    rows.add(row);
                }
            }
            if (rows.size() >= allowed && hasMoreRows(workbook, iterator, limits)) {
                throw new UnreadableFileException("La hoja trae más de " + (allowed - 1) + " filas. Divídela en partes.");
            }
        }
        return List.copyOf(rows);
    }

    private static boolean hasMoreRows(ReadableWorkbook workbook, Iterator<Row> iterator, Limits limits) {
        while (iterator.hasNext()) {
            if (textOf(workbook, iterator.next(), limits.maxColumns()).cells().stream().anyMatch(value -> !value.isBlank())) {
                return true;
            }
        }
        return false;
    }

    private static SourceRow textOf(ReadableWorkbook workbook, Row row, int maxColumns) {
        String[] cells = new String[0];
        for (Cell cell : row) {
            if (cell == null || cell.getColumnIndex() >= maxColumns) {
                continue;
            }
            int column = cell.getColumnIndex();
            if (column >= cells.length) {
                int previous = cells.length;
                cells = Arrays.copyOf(cells, column + 1);
                Arrays.fill(cells, previous, cells.length, "");
            }
            cells[column] = text(cell, workbook.isDate1904());
        }
        return new SourceRow(row.getRowNum(), List.of(cells));
    }

    /**
     * The text of one cell. A formula gives the value Excel saved for it; an error, such as {@code #N/A}, gives its
     * code, so the row fails with a reason instead of passing as empty.
     */
    static String text(Cell cell, boolean date1904) {
        Object value = cell.getValue();
        return switch (cell.getType()) {
            case EMPTY -> "";
            case NUMBER -> number((BigDecimal) value, cell.getDataFormatString(), date1904);
            case FORMULA -> value instanceof BigDecimal number
                    ? number(number, cell.getDataFormatString(), date1904)
                    : value == null ? "" : value.toString().strip();
            case ERROR -> cell.getRawValue() == null ? "" : cell.getRawValue();
            case BOOLEAN -> Boolean.TRUE.equals(value) ? "VERDADERO" : "FALSO";
            case STRING -> value == null ? "" : value.toString().strip();
        };
    }

    /**
     * Turns a number of a cell into the text the owner sees in Excel, without ever going through {@code double}.
     *
     * @param value    the number as Excel wrote it in the file
     * @param format   the number format of the cell, or {@code null}
     * @param date1904 whether the workbook counts days from 1904, as old Mac workbooks do
     * @return a plain decimal, a date as {@code yyyy-MM-dd}, or a code padded with the zeros of its format
     */
    static String number(BigDecimal value, String format, boolean date1904) {
        String pattern = format == null ? "" : withoutLiterals(format);
        if (isDate(pattern)) {
            long days = value.setScale(0, RoundingMode.FLOOR).longValueExact();
            return (date1904 ? EPOCH_1904 : EPOCH_1900).plusDays(days).toString();
        }
        BigDecimal clean = value.round(EXCEL_DIGITS);
        if (pattern.contains("%")) {
            clean = clean.movePointRight(2);
        }
        clean = clean.signum() == 0 ? BigDecimal.ZERO : clean.stripTrailingZeros();
        String text = clean.toPlainString();
        if (pattern.matches("0{2,}") && clean.scale() <= 0 && clean.signum() >= 0 && text.length() < pattern.length()) {
            return "0".repeat(pattern.length() - text.length()) + text;
        }
        return text;
    }

    /** The format without its quoted text, escaped characters and {@code [...]} parts such as colors or locales. */
    private static String withoutLiterals(String format) {
        return format.replaceAll("\"[^\"]*\"", "").replaceAll("\\\\.", "").replaceAll("\\[[^]]*]", "")
                .toLowerCase(Locale.ROOT).strip();
    }

    private static boolean isDate(String pattern) {
        if (pattern.isEmpty() || pattern.equals("general")) {
            return false;
        }
        return pattern.contains("y") || pattern.contains("d")
                || (pattern.contains("m") && (pattern.contains("h") || pattern.contains("s")));
    }

    // -- the ZIP, before anything reads it ------------------------------------------------------------------------

    /**
     * Unpacks every part of the ZIP once, counting bytes, and refuses what is not a plain workbook. It uses the same
     * ZIP library and the same in-memory view that the reader uses, so what was checked is exactly what is read.
     *
     * @return whether the workbook has a part of styles, where the number formats live
     */
    static boolean inspect(byte[] file, Limits limits) {
        if (file.length == 0) {
            throw new UnreadableFileException("El archivo está vacío.");
        }
        if (file.length > limits.maxFileBytes()) {
            throw new UnreadableFileException("El archivo pesa más de " + limits.maxFileBytes() / (1024 * 1024)
                    + " MB. Divídelo en partes.");
        }
        byte[] signature = Arrays.copyOf(file, SIGNATURE_BYTES);
        if (ReadableWorkbook.isOLE2Header(signature)) {
            throw new UnreadableFileException("Es un archivo de Excel antiguo (.xls) o protegido con contraseña. "
                    + "Ábrelo en Excel, quita la contraseña si tiene y guárdalo como «Libro de Excel (.xlsx)».");
        }
        if (!ReadableWorkbook.isOOXMLZipHeader(signature)) {
            throw new UnreadableFileException("El archivo no es un libro de Excel .xlsx.");
        }
        try (ZipFile zip = ZipFile.builder().setSeekableByteChannel(new SeekableInMemoryByteChannel(file)).get()) {
            long unpacked = 0;
            int entries = 0;
            boolean styled = false;
            for (ZipArchiveEntry entry : Collections.list(zip.getEntries())) {
                if (++entries > limits.maxEntries()) {
                    throw bomb();
                }
                String name = entry.getName().toLowerCase(Locale.ROOT);
                refuseForbidden(name);
                unpacked += unpack(zip, entry, name, unpacked, limits);
                styled |= name.equals("xl/styles.xml");
            }
            return styled;
        } catch (IOException e) {
            throw broken(e);
        }
    }

    private static void refuseForbidden(String name) {
        if (name.endsWith("vbaproject.bin") || name.startsWith("xl/macrosheets/") || name.startsWith("xl/dialogsheets/")
                || name.startsWith("xl/activex/")) {
            throw new UnreadableFileException("El archivo tiene macros. Guárdalo como «Libro de Excel (.xlsx)», sin "
                    + "macros, y vuelve a intentarlo.");
        }
        if (name.startsWith("xl/externallinks/")) {
            throw new UnreadableFileException("El archivo tiene vínculos a otros libros. En Excel usa «Datos > Editar "
                    + "vínculos > Romper vínculo», guárdalo y vuelve a intentarlo.");
        }
    }

    /** Unpacks one part and returns how many bytes it had. */
    private static long unpack(ZipFile zip, ZipArchiveEntry entry, String name, long unpackedBefore, Limits limits)
            throws IOException {
        boolean xml = name.endsWith(".xml") || name.endsWith(".rels");
        long compressed = Math.max(entry.getCompressedSize(), 1);
        long size = 0;
        // The content types are read whole: the type that marks a macro workbook can sit anywhere in them.
        byte[] prolog = new byte[!xml ? 0 : name.equals(CONTENT_TYPES) ? CONTENT_TYPES_BYTES : PROLOG_BYTES];
        int prologLength = 0;
        byte[] buffer = new byte[8_192];
        try (InputStream in = zip.getInputStream(entry)) {
            int read;
            while ((read = in.read(buffer)) != -1) {
                if (prologLength < prolog.length) {
                    int copied = Math.min(read, prolog.length - prologLength);
                    System.arraycopy(buffer, 0, prolog, prologLength, copied);
                    prologLength += copied;
                }
                size += read;
                if (unpackedBefore + size > limits.maxUnpackedBytes()
                        || (size > RATIO_FLOOR_BYTES && size / compressed > limits.maxRatio())) {
                    throw bomb();
                }
            }
        }
        if (xml) {
            refuseUnsafeXml(name, new String(prolog, 0, prologLength, StandardCharsets.ISO_8859_1));
        }
        return size;
    }

    /** A DTD can make a small file expand without end, and a macro workbook can be renamed to {@code .xlsx}. */
    private static void refuseUnsafeXml(String name, String prolog) {
        if (prolog.startsWith("\u00fe\u00ff") || prolog.startsWith("\u00ff\u00fe") || prolog.contains("<!DOCTYPE")
                || prolog.contains("<!ENTITY")) {
            throw new UnreadableFileException("El archivo tiene partes que no son de un libro normal de Excel. Ábrelo "
                    + "en Excel y guárdalo de nuevo como .xlsx.");
        }
        if (name.equals(CONTENT_TYPES) && prolog.contains("macroEnabled")) {
            throw new UnreadableFileException("El archivo tiene macros (.xlsm). Guárdalo como «Libro de Excel (.xlsx)», "
                    + "sin macros, y vuelve a intentarlo.");
        }
    }

    private static UnreadableFileException bomb() {
        return new UnreadableFileException("El archivo se expande a mucho más de lo que pesa y no parece una lista de "
                + "productos. Ábrelo en Excel, copia solo la hoja de productos a un libro nuevo y guárdalo.");
    }

    private static UnreadableFileException broken(Exception cause) {
        return new UnreadableFileException("No se pudo leer el libro de Excel. Ábrelo en Excel y guárdalo de nuevo como "
                + "«Libro de Excel (.xlsx)».", cause);
    }
}
