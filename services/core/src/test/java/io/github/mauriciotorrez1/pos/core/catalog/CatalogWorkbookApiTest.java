package io.github.mauriciotorrez1.pos.core.catalog;

import static org.assertj.core.api.Assertions.assertThat;

import io.github.mauriciotorrez1.pos.core.identity.Role;
import io.github.mauriciotorrez1.pos.security.SecuredApiTest;
import java.util.UUID;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.HttpMethod;
import org.springframework.http.MediaType;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/** Loading the catalog from an Excel workbook (F4-12, ADR 0140), with the same report as a CSV file (F0-18). */
class CatalogWorkbookApiTest extends SecuredApiTest {

    private static final MediaType XLSX =
            MediaType.parseMediaType("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");

    @Autowired
    private JsonMapper json;

    private UUID tenant;
    private Actor owner;
    private Actor cashier;

    @BeforeAll
    void seed() {
        tenant = seedTenant();
        owner = seedActor(tenant, Role.OWNER, true);
        cashier = seedActor(tenant, Role.CASHIER, true);
    }

    private record Answer(int status, JsonNode body, String text) {
    }

    private Answer post(Actor actor, String path, byte[] workbook) {
        var result = client.method(HttpMethod.POST).uri(path).header("Authorization", actor.bearer()).contentType(XLSX)
                .body(workbook).exchange().expectBody(String.class).returnResult();
        String text = result.getResponseBody();
        boolean isJson = text != null && text.startsWith("{");
        return new Answer(result.getStatus().value(), isJson ? json.readTree(text) : null, text);
    }

    private long priceOf(String code) {
        return admin.queryForObject("""
                SELECT p.unit_price_e4 FROM product p JOIN product_code c ON c.product_id = p.id
                WHERE c.code = ? AND p.tenant_id = ?
                """, Long.class, code, tenant);
    }

    private long productsNamed(String prefix) {
        return admin.queryForObject("SELECT count(*) FROM product WHERE tenant_id = ? AND name LIKE ?", Long.class, tenant,
                prefix + "%");
    }

    @Test
    void theSheetsComeWithTheirFirstRowsAndTheColumnsTheirTitlesSuggest() {
        Answer answer = post(owner, "/imports/catalog/workbook/sheets", CatalogWorkbookTest.fixture("catalogo.xlsx"));

        assertThat(answer.status()).as(answer.text()).isEqualTo(200);
        JsonNode sheets = answer.body().get("sheets");
        assertThat(sheets.size()).isEqualTo(3);
        JsonNode products = sheets.get(1);
        assertThat(products.get("name").asString()).isEqualTo("Productos");
        assertThat(products.get("rows").get(1).get("cells").get(0).asString()).isEqualTo("0075010000001");
        assertThat(products.get("suggested").get("code").asInt()).isZero();
        assertThat(products.get("suggested").get("price").asInt()).isEqualTo(2);
        assertThat(products.get("suggested").get("tax").asInt()).isEqualTo(4);
        assertThat(sheets.get(2).get("hidden").asBoolean()).isTrue();
    }

    @Test
    void aSheetLoadsItsGoodRowsAndReportsTheBadOnesByTheirExcelRow() {
        byte[] workbook = CatalogWorkbookTest.fixture("catalogo.xlsx");

        Answer check = post(owner, "/imports/catalog/workbook?sheet=Productos&dryRun=true", workbook);
        assertThat(check.status()).as(check.text()).isEqualTo(200);
        assertThat(check.body().get("dryRun").asBoolean()).isTrue();
        assertThat(check.body().get("created").asInt()).isEqualTo(3);
        assertThat(productsNamed("Libro")).isZero();

        Answer load = post(owner, "/imports/catalog/workbook?sheet=Productos&code=0&name=1&price=2&unit=3&tax=4", workbook);

        assertThat(load.status()).as(load.text()).isEqualTo(200);
        assertThat(load.body().get("rowsRead").asInt()).isEqualTo(5);
        assertThat(load.body().get("created").asInt()).isEqualTo(3);
        JsonNode invalid = load.body().get("invalid");
        assertThat(invalid.size()).isEqualTo(2);
        assertThat(invalid.get(0).get("line").asInt()).isEqualTo(6);
        assertThat(invalid.get(0).get("reason").asString()).contains("precio");
        assertThat(invalid.get(1).get("line").asInt()).isEqualTo(7);
        assertThat(invalid.get(1).get("reason").asString()).contains("caja");
        assertThat(load.body().get("ignoredColumns").toString()).contains("Existencia");
        // Leading zeros stay, prices are exact integers at the scale of ADR 0011, the formula kept its saved value.
        assertThat(priceOf("0075010000001")).isEqualTo(1_355_000L);
        assertThat(priceOf("0012345")).isEqualTo(125_000L);
        assertThat(priceOf("LIB-04")).isEqualTo(199_900L);
        assertThat(admin.queryForObject("""
                SELECT p.tax_rate_bp FROM product p JOIN product_code c ON c.product_id = p.id
                WHERE c.code = '0075010000001' AND p.tenant_id = ?
                """, Integer.class, tenant)).isEqualTo(1600);

        Answer again = post(owner, "/imports/catalog/workbook?sheet=Productos", workbook);
        assertThat(again.body().get("created").asInt()).isZero();
        assertThat(again.body().get("alreadyThere").asInt()).isEqualTo(3);
    }

    @Test
    void theOwnerMapsColumnsWhoseTitlesSayNothing() {
        byte[] workbook = CatalogWorkbookTest.fixture("catalogo.xlsx");

        Answer byTitle = post(owner, "/imports/catalog/workbook?sheet=Sin títulos&dryRun=true", workbook);
        assertThat(byTitle.status()).isEqualTo(400);
        assertThat(byTitle.body().get("detail").asString()).contains("Faltan columnas");

        Answer mapped = post(owner, "/imports/catalog/workbook?sheet=Sin títulos&code=0&name=1&price=2", workbook);
        assertThat(mapped.status()).as(mapped.text()).isEqualTo(200);
        assertThat(mapped.body().get("created").asInt()).isEqualTo(1);
        assertThat(priceOf("LIB-M1")).isEqualTo(420_000L);
    }

    @Test
    void aColumnPickedTwiceOrOutsideTheSheetIsRefused() {
        byte[] workbook = CatalogWorkbookTest.fixture("catalogo.xlsx");

        Answer twice = post(owner, "/imports/catalog/workbook?sheet=Productos&code=0&name=0&price=2&dryRun=true", workbook);
        assertThat(twice.status()).isEqualTo(400);
        assertThat(twice.body().get("detail").asString()).contains("misma columna");

        Answer outside = post(owner, "/imports/catalog/workbook?sheet=Productos&code=0&name=1&price=40&dryRun=true", workbook);
        assertThat(outside.status()).isEqualTo(400);
        assertThat(outside.body().get("detail").asString()).contains("no tiene título");
    }

    @Test
    void unsafeWorkbooksAreRefusedWithAReasonForTheOwner() {
        for (String name : new String[] {"macros.xlsx", "vinculos.xlsx", "dtd.xlsx", "bomba.xlsx", "antiguo.xlsx"}) {
            Answer answer = post(owner, "/imports/catalog/workbook/sheets", CatalogWorkbookTest.fixture(name));

            assertThat(answer.status()).as(name).isEqualTo(400);
            assertThat(answer.body().get("detail").asString()).as(name).isNotBlank();
        }
    }

    @Test
    void anUploadOverFiveMegabytesIsRefusedWhileItArrives() {
        Answer answer = post(owner, "/imports/catalog/workbook/sheets", new byte[5 * 1024 * 1024 + 1]);

        assertThat(answer.status()).isEqualTo(400);
        assertThat(answer.body().get("detail").asString()).contains("5 MB");
    }

    @Test
    void aCashierCannotImport() {
        byte[] workbook = CatalogWorkbookTest.fixture("catalogo.xlsx");

        assertThat(post(cashier, "/imports/catalog/workbook/sheets", workbook).status()).isEqualTo(403);
        assertThat(post(cashier, "/imports/catalog/workbook?sheet=Productos", workbook).status()).isEqualTo(403);
    }
}
