package io.github.mauriciotorrez1.pos.core.catalog;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import io.github.mauriciotorrez1.pos.core.catalog.CatalogImport.SourceRow;
import io.github.mauriciotorrez1.pos.core.catalog.CatalogImport.UnreadableFileException;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.UncheckedIOException;
import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;
import org.junit.jupiter.api.Test;

/** The reader of .xlsx workbooks and the checks it makes before reading one (F4-12, ADR 0140). */
class CatalogWorkbookTest {

    private static final CatalogWorkbook.Limits LIMITS = CatalogWorkbook.Limits.DEFAULT;

    static byte[] fixture(String name) {
        try (InputStream in = CatalogWorkbookTest.class.getResourceAsStream("/catalog/xlsx/" + name)) {
            if (in == null) {
                throw new IllegalStateException("missing fixture " + name);
            }
            return in.readAllBytes();
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }

    @Test
    void theSheetsComeInTheOrderOfTheirTabsWithTheirFirstRows() {
        List<CatalogWorkbook.SheetPreview> sheets = CatalogWorkbook.preview(fixture("catalogo.xlsx"), 3, LIMITS);

        assertThat(sheets).extracting(CatalogWorkbook.SheetPreview::name).containsExactly("Notas", "Productos", "Sin títulos");
        assertThat(sheets).extracting(CatalogWorkbook.SheetPreview::hidden).containsExactly(false, false, true);
        assertThat(sheets.get(1).rows()).hasSize(3);
        assertThat(sheets.get(1).rows().get(0).cells())
                .containsExactly("Código", "Descripción", "Precio Venta", "Unidad", "IVA", "Existencia", "Alta");
    }

    @Test
    void cellsReadAsTheOwnerSeesThemInExcel() {
        List<SourceRow> rows = CatalogWorkbook.readSheet(fixture("catalogo.xlsx"), "Productos", 100, LIMITS);

        assertThat(rows).extracting(SourceRow::line).containsExactly(1, 2, 3, 4, 6, 7);
        // Text keeps its zeros; 0.16 shown as 16% reads 16; a date reads as a date.
        assertThat(rows.get(1).cells()).containsExactly("0075010000001", "Libro martillo", "135.5", "pieza", "16", "4",
                "2024-01-01");
        // A number with a format of zeros gets its zeros back.
        assertThat(rows.get(2).cells().get(0)).isEqualTo("0012345");
        // A formula gives the value Excel saved, without its binary noise.
        assertThat(rows.get(3).cells().get(2)).isEqualTo("19.99");
        // An error stays visible so the row fails with a reason.
        assertThat(rows.get(4).cells().get(2)).isEqualTo("#N/A");
        // A 13-digit code stored as a number reads whole, never in scientific notation.
        assertThat(rows.get(5).cells().get(0)).isEqualTo("7501000000007");
    }

    @Test
    void numbersNeverGoThroughDouble() {
        assertThat(CatalogWorkbook.number(new BigDecimal("0.30000000000000004"), null, false)).isEqualTo("0.3");
        assertThat(CatalogWorkbook.number(new BigDecimal("19.98765"), "General", false)).isEqualTo("19.98765");
        assertThat(CatalogWorkbook.number(new BigDecimal("1.5E+3"), null, false)).isEqualTo("1500");
        assertThat(CatalogWorkbook.number(new BigDecimal("0"), "0.00", false)).isEqualTo("0");
        assertThat(CatalogWorkbook.number(new BigDecimal("0.08"), "0.00%", false)).isEqualTo("8");
        assertThat(CatalogWorkbook.number(new BigDecimal("45292.75"), "yyyy-mm-dd hh:mm", false)).isEqualTo("2024-01-01");
        assertThat(CatalogWorkbook.number(new BigDecimal("0"), "d/m/yy", true)).isEqualTo("1904-01-01");
        assertThat(CatalogWorkbook.number(new BigDecimal("12"), "\"Pza\" 0", false)).isEqualTo("12");
    }

    @Test
    void aMissingSheetIsNamed() {
        assertThatThrownBy(() -> CatalogWorkbook.readSheet(fixture("catalogo.xlsx"), "Ventas", 100, LIMITS))
                .isInstanceOf(UnreadableFileException.class).hasMessageContaining("«Ventas»");
    }

    @Test
    void macrosAreRefusedEvenUnderAnXlsxName() {
        assertThatThrownBy(() -> CatalogWorkbook.preview(fixture("macros.xlsx"), 3, LIMITS))
                .isInstanceOf(UnreadableFileException.class).hasMessageContaining("macros");
    }

    @Test
    void linksToOtherWorkbooksAreRefused() {
        assertThatThrownBy(() -> CatalogWorkbook.preview(fixture("vinculos.xlsx"), 3, LIMITS))
                .isInstanceOf(UnreadableFileException.class).hasMessageContaining("vínculos");
    }

    @Test
    void aDtdIsRefusedBeforeAnyParserSeesIt() {
        assertThatThrownBy(() -> CatalogWorkbook.preview(fixture("dtd.xlsx"), 3, LIMITS))
                .isInstanceOf(UnreadableFileException.class).hasMessageContaining("no son de un libro normal");
    }

    @Test
    void aZipBombIsRefusedByItsRatio() {
        assertThatThrownBy(() -> CatalogWorkbook.preview(fixture("bomba.xlsx"), 3, LIMITS))
                .isInstanceOf(UnreadableFileException.class).hasMessageContaining("se expande");
    }

    @Test
    void theUnpackedTotalIsCappedWhateverTheRatio() {
        CatalogWorkbook.Limits tiny = new CatalogWorkbook.Limits(LIMITS.maxFileBytes(), 2_000, 2_000, 100, 60);

        assertThatThrownBy(() -> CatalogWorkbook.preview(fixture("catalogo.xlsx"), 3, tiny))
                .isInstanceOf(UnreadableFileException.class).hasMessageContaining("se expande");
    }

    @Test
    void oldOrPasswordProtectedWorkbooksAreExplained() {
        assertThatThrownBy(() -> CatalogWorkbook.preview(fixture("antiguo.xlsx"), 3, LIMITS))
                .isInstanceOf(UnreadableFileException.class).hasMessageContaining(".xls");
    }

    @Test
    void anythingElseIsNotAWorkbook() {
        byte[] csv = "Código,Nombre,Precio\n1,a,2\n".getBytes(StandardCharsets.UTF_8);

        assertThatThrownBy(() -> CatalogWorkbook.preview(csv, 3, LIMITS))
                .isInstanceOf(UnreadableFileException.class).hasMessageContaining("no es un libro de Excel");
        assertThatThrownBy(() -> CatalogWorkbook.preview(new byte[0], 3, LIMITS))
                .isInstanceOf(UnreadableFileException.class).hasMessageContaining("vacío");
    }

    @Test
    void aBrokenZipIsExplained() {
        byte[] good = fixture("catalogo.xlsx");
        byte[] truncated = java.util.Arrays.copyOf(good, good.length / 2);

        assertThatThrownBy(() -> CatalogWorkbook.preview(truncated, 3, LIMITS))
                .isInstanceOf(UnreadableFileException.class).hasMessageContaining("No se pudo leer");
    }

    @Test
    void aFileOverTheCapIsRefusedBeforeUnpacking() {
        CatalogWorkbook.Limits small = new CatalogWorkbook.Limits(1_000, LIMITS.maxUnpackedBytes(), 2_000, 100, 60);

        assertThatThrownBy(() -> CatalogWorkbook.preview(fixture("catalogo.xlsx"), 3, small))
                .isInstanceOf(UnreadableFileException.class).hasMessageContaining("pesa más de");
    }

    @Test
    void aSheetWithTooManyRowsIsRefusedButOneAtTheCapLoads() {
        byte[] atCap = workbookWithRows(5);

        assertThat(CatalogWorkbook.readSheet(atCap, "Hoja1", 5, LIMITS)).hasSize(6);
        assertThatThrownBy(() -> CatalogWorkbook.readSheet(workbookWithRows(6), "Hoja1", 5, LIMITS))
                .isInstanceOf(UnreadableFileException.class).hasMessageContaining("más de 5 filas");
    }

    @Test
    void columnsPastTheCapAreLeftOut() {
        CatalogWorkbook.Limits narrow = new CatalogWorkbook.Limits(LIMITS.maxFileBytes(), LIMITS.maxUnpackedBytes(), 2_000,
                100, 2);

        List<SourceRow> rows = CatalogWorkbook.readSheet(fixture("catalogo.xlsx"), "Productos", 100, narrow);

        assertThat(rows.get(0).cells()).containsExactly("Código", "Descripción");
    }

    /** A plain workbook with one sheet: titles and the given number of product rows. */
    static byte[] workbookWithRows(int count) {
        StringBuilder sheet = new StringBuilder("<?xml version=\"1.0\" encoding=\"UTF-8\"?><worksheet xmlns=\""
                + "http://schemas.openxmlformats.org/spreadsheetml/2006/main\"><sheetData>"
                + "<row r=\"1\"><c r=\"A1\" t=\"inlineStr\"><is><t>Código</t></is></c><c r=\"B1\" t=\"inlineStr\"><is>"
                + "<t>Nombre</t></is></c><c r=\"C1\" t=\"inlineStr\"><is><t>Precio</t></is></c></row>");
        for (int index = 1; index <= count; index++) {
            int row = index + 1;
            sheet.append("<row r=\"").append(row).append("\"><c r=\"A").append(row).append("\" t=\"inlineStr\"><is><t>GEN-")
                    .append(index).append("</t></is></c><c r=\"B").append(row).append("\" t=\"inlineStr\"><is><t>Generado ")
                    .append(index).append("</t></is></c><c r=\"C").append(row).append("\"><v>10</v></c></row>");
        }
        sheet.append("</sheetData></worksheet>");
        return zip(sheet.toString());
    }

    private static byte[] zip(String sheet) {
        String main = "http://schemas.openxmlformats.org/";
        try (ByteArrayOutputStream bytes = new ByteArrayOutputStream(); ZipOutputStream out = new ZipOutputStream(bytes)) {
            put(out, "[Content_Types].xml", "<?xml version=\"1.0\" encoding=\"UTF-8\"?><Types xmlns=\"" + main
                    + "package/2006/content-types\"><Default Extension=\"rels\" ContentType=\"application/vnd."
                    + "openxmlformats-package.relationships+xml\"/><Default Extension=\"xml\" ContentType=\"application/xml\"/>"
                    + "<Override PartName=\"/xl/workbook.xml\" ContentType=\"application/vnd.openxmlformats-officedocument."
                    + "spreadsheetml.sheet.main+xml\"/><Override PartName=\"/xl/worksheets/sheet1.xml\" ContentType=\""
                    + "application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml\"/></Types>");
            put(out, "_rels/.rels", "<?xml version=\"1.0\" encoding=\"UTF-8\"?><Relationships xmlns=\"" + main
                    + "package/2006/relationships\"><Relationship Id=\"rId1\" Type=\"" + main
                    + "officeDocument/2006/relationships/officeDocument\" Target=\"xl/workbook.xml\"/></Relationships>");
            put(out, "xl/workbook.xml", "<?xml version=\"1.0\" encoding=\"UTF-8\"?><workbook xmlns=\"" + main
                    + "spreadsheetml/2006/main\" xmlns:r=\"" + main + "officeDocument/2006/relationships\"><sheets>"
                    + "<sheet name=\"Hoja1\" sheetId=\"1\" r:id=\"rId1\"/></sheets></workbook>");
            put(out, "xl/_rels/workbook.xml.rels", "<?xml version=\"1.0\" encoding=\"UTF-8\"?><Relationships xmlns=\""
                    + main + "package/2006/relationships\"><Relationship Id=\"rId1\" Type=\"" + main
                    + "officeDocument/2006/relationships/worksheet\" Target=\"worksheets/sheet1.xml\"/></Relationships>");
            put(out, "xl/worksheets/sheet1.xml", sheet);
            out.finish();
            return bytes.toByteArray();
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }

    private static void put(ZipOutputStream out, String name, String content) throws IOException {
        out.putNextEntry(new ZipEntry(name));
        out.write(content.getBytes(StandardCharsets.UTF_8));
        out.closeEntry();
    }
}
