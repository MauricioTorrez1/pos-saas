package io.github.mauriciotorrez1.pos.core.storefront;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.jwt;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;

import io.github.mauriciotorrez1.pos.core.CoreApplication;
import io.github.mauriciotorrez1.pos.db.PostgresTestConfiguration;
import io.github.mauriciotorrez1.pos.id.Uuid7;
import io.github.mauriciotorrez1.pos.tenant.TenantContext;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.context.annotation.Import;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.JwtRequestPostProcessor;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/**
 * The public storefront and the owner's settings over the real HTTP layer, permissions and database (F3-01, F3-02,
 * ADR 0155): only published, active, priced products show; costs, codes and exact stock never leave; another business
 * never shows through a slug; and the web keeps the safety margin back.
 */
@SpringBootTest(classes = CoreApplication.class)
@AutoConfigureMockMvc
@Import(PostgresTestConfiguration.class)
class StorefrontApiTest {

    private static final JsonMapper JSON = JsonMapper.builder().build();
    /** Keys that would mean an internal field leaked into a public answer. */
    private static final List<String> FORBIDDEN_KEYS = List.of("cost", "unitcoste6", "code", "codes", "barcode",
            "satproductkey", "satunitkey", "stock", "onhandmilli", "quantitymilli", "safetymarginmilli", "lowstockmilli",
            "tenantid", "status", "taxfactor", "taxratebp", "enabled");

    @Autowired
    private MockMvc mvc;

    @Autowired
    @Qualifier("adminJdbc")
    private JdbcTemplate admin;

    @Autowired
    private JdbcTemplate app;

    @Autowired
    private TransactionTemplate transaction;

    private final UUID tenant = Uuid7.next();
    private final UUID otherTenant = Uuid7.next();
    private final String slug = "tienda-" + Long.toString(System.nanoTime(), 36);
    private final String otherSlug = "otra-" + Long.toString(System.nanoTime(), 36);

    private UUID hammer;
    private UUID wire;
    private UUID unpublished;
    private UUID inactive;
    private UUID removed;
    private UUID free;
    private UUID otherProduct;

    @BeforeEach
    void seed() {
        for (UUID business : new UUID[] {tenant, otherTenant}) {
            admin.update("INSERT INTO tenant (id, name) VALUES (?, 'Negocio') ON CONFLICT DO NOTHING", business);
        }
        hammer = product(tenant, "Martillo de uña", "piece", 1_890_000, 950_000_000L);
        wire = product(tenant, "Cable calibre 12", "meter", 185_000, 9_000_000L);
        unpublished = product(tenant, "Martillo secreto", "piece", 500_000, 100_000_000L);
        inactive = product(tenant, "Martillo viejo", "piece", 500_000, null);
        removed = product(tenant, "Martillo borrado", "piece", 500_000, null);
        free = product(tenant, "Martillo sin precio", "piece", 0, null);
        otherProduct = product(otherTenant, "Martillo de otro negocio", "piece", 2_000_000, 1_000_000_000L);
        admin.update("INSERT INTO product_code (tenant_id, code, product_id, kind) VALUES (?, ?, ?, 'barcode')",
                tenant, "750" + Long.toString(System.nanoTime()).substring(0, 10), hammer);

        receive(tenant, hammer, 20_000);
        receive(tenant, wire, 100_000);
        receive(otherTenant, otherProduct, 50_000);

        settings(tenant, slug, true, 2_000, 3_000);
        settings(otherTenant, otherSlug, true, 0, 3_000);
        publish(tenant, hammer, "Herramienta", "Martillo de acero forjado.", "https://cdn.example.com/martillo.jpg", null);
        publish(tenant, wire, "Eléctrico", null, null, 95_000L);
        publish(tenant, inactive, "Herramienta", null, null, null);
        publish(tenant, removed, "Herramienta", null, null, null);
        publish(tenant, free, "Herramienta", null, null, null);
        publish(otherTenant, otherProduct, "Herramienta", null, null, null);
        // Published while they were fine; the catalog changed them afterwards.
        admin.update("UPDATE product SET status = 'inactive' WHERE id = ?", inactive);
        admin.update("UPDATE product SET deleted_at = now() WHERE id = ?", removed);
    }

    @Test
    void theStorefrontListsOnlyPublishedActivePricedProducts() throws Exception {
        JsonNode front = ok("/public/storefronts/" + slug);
        assertThat(front.get("productCount").asInt()).isEqualTo(2);
        assertThat(front.get("categories")).hasSize(2);
        assertThat(front.get("categories").get(0).get("name").asString()).isEqualTo("Eléctrico");

        JsonNode page = ok("/public/storefronts/" + slug + "/products");
        assertThat(names(page)).containsExactly("Cable calibre 12", "Martillo de uña");
        assertThat(page.get("totalItems").asInt()).isEqualTo(2);
        assertThat(page.get("items").get(1).get("unitPriceE4").asLong()).isEqualTo(1_890_000);
        assertThat(page.get("items").get(1).get("imageUrl").asString()).isEqualTo("https://cdn.example.com/martillo.jpg");
        assertThat(page.get("items").get(1).get("description").isNull()).as("the text is only on the product page").isTrue();

        for (UUID hidden : new UUID[] {unpublished, inactive, removed, free}) {
            assertThat(status(get("/public/storefronts/" + slug + "/products/" + hidden))).as(hidden.toString()).isEqualTo(404);
        }
        JsonNode product = ok("/public/storefronts/" + slug + "/products/" + hammer);
        assertThat(product.get("description").asString()).isEqualTo("Martillo de acero forjado.");
    }

    @Test
    void noCostCodeStockOrMarginEverLeaves() throws Exception {
        List<String> answers = new ArrayList<>();
        for (String path : new String[] {"/public/storefronts", "/public/storefronts/" + slug,
                "/public/storefronts/" + slug + "/products", "/public/storefronts/" + slug + "/products/" + hammer,
                "/public/storefronts/" + slug + "/sitemap"}) {
            MvcResult result = mvc.perform(get(path)).andReturn();
            assertThat(result.getResponse().getStatus()).as(path).isEqualTo(200);
            assertThat(result.getResponse().getHeader("Cache-Control")).as(path).contains("public").contains("max-age=60");
            String body = result.getResponse().getContentAsString();
            answers.add(body);
            assertNoForbiddenKey(JSON.readTree(body), path);
        }
        String all = String.join("\n", answers);
        assertThat(all).as("the cost of the hammer").doesNotContain("950000000");
        assertThat(all).doesNotContain(tenant.toString()).doesNotContain("Martillo secreto");
    }

    @Test
    void aSlugNeverShowsAnotherBusiness() throws Exception {
        assertThat(status(get("/public/storefronts/" + slug + "/products/" + otherProduct))).isEqualTo(404);
        assertThat(names(ok(get("/public/storefronts/" + slug + "/products").param("query", "otro")))).isEmpty();
        assertThat(names(ok("/public/storefronts/" + otherSlug + "/products"))).containsExactly("Martillo de otro negocio");
        assertThat(status(get("/public/storefronts/" + otherSlug + "/products/" + hammer))).isEqualTo(404);
        assertThat(ok("/public/storefronts/" + slug + "/sitemap").findValuesAsString("id"))
                .containsExactlyInAnyOrder(hammer.toString(), wire.toString());
    }

    @Test
    void aSignedInVisitorSeesTheSameStorefrontAsAnyone() throws Exception {
        assertThat(status(get("/public/storefronts/" + slug + "/products").with(token(otherTenant, "owner"))))
                .isEqualTo(200);
        assertThat(names(JSON.readTree(mvc.perform(get("/public/storefronts/" + slug + "/products")
                .with(token(otherTenant, "owner"))).andReturn().getResponse().getContentAsString())))
                .doesNotContain("Martillo de otro negocio");
        assertThat(status(get("/public/storefronts").with(token(tenant, "owner")))).isEqualTo(200);
    }

    @Test
    void theWebKeepsTheSafetyMarginBack() throws Exception {
        // Hammer: 20 on hand, storefront margin 2, "few" at 3: 18 left, available.
        assertThat(availability(hammer)).isEqualTo("in_stock");
        // Wire: 100 m on hand, its own margin 95 m: 5 m left, above 3: available; sell 3 m and it is few.
        assertThat(availability(wire)).isEqualTo("in_stock");
        waste(tenant, wire, -3_000);
        settings(tenant, slug, true, 2_000, 3_000, "Tienda renombrada");
        assertThat(availability(wire)).isEqualTo("low_stock");
        // Raise the storefront margin to everything the hammer has: sold out on the web, still 20 in the store.
        settings(tenant, slug, true, 20_000, 3_000);
        assertThat(availability(hammer)).isEqualTo("out_of_stock");
    }

    @Test
    void aStorefrontTurnedOffOrUnknownIsNotFoundAndLeavesTheDirectory() throws Exception {
        assertThat(ok("/public/storefronts").findValuesAsString("slug")).contains(slug, otherSlug);
        settings(otherTenant, otherSlug, false, 0, 3_000);
        assertThat(status(get("/public/storefronts/" + otherSlug))).isEqualTo(404);
        assertThat(status(get("/public/storefronts/" + otherSlug + "/products"))).isEqualTo(404);
        assertThat(status(get("/public/storefronts/no-existe-" + slug))).isEqualTo(404);
        assertThat(status(get("/public/storefronts/NOT_A_SLUG"))).isEqualTo(404);
        assertThat(status(get("/public/storefronts/" + slug + "/products/not-a-uuid"))).isEqualTo(404);
    }

    @Test
    void theSearchIgnoresAccentsAndCaseAndTheCategoryFilters() throws Exception {
        String products = "/public/storefronts/" + slug + "/products";
        assertThat(names(ok(get(products).param("query", "MARTILLO DE UNA")))).containsExactly("Martillo de uña");
        assertThat(names(ok(get(products).param("category", "Eléctrico")))).containsExactly("Cable calibre 12");
        assertThat(names(ok(get(products).param("query", "%")))).as("a wildcard is a literal").isEmpty();
    }

    @Test
    void theOwnerSetsUpTheStorefrontAndPublishesAndEveryChangeIsAudited() throws Exception {
        UUID business = Uuid7.next();
        admin.update("INSERT INTO tenant (id, name) VALUES (?, 'Nuevo')", business);
        UUID drill = product(business, "Taladro", "piece", 15_000_000, 800_000_000L);
        String newSlug = "nuevo-" + Long.toString(System.nanoTime(), 36);

        JsonNode none = JSON.readTree(mvc.perform(get("/storefront/settings").with(token(business, "owner"))).andReturn()
                .getResponse().getContentAsString());
        assertThat(none.get("enabled").asBoolean()).isFalse();
        assertThat(none.get("slug").isNull()).isTrue();

        MvcResult changed = mvc.perform(put("/storefront/settings").with(token(business, "owner"))
                .contentType(MediaType.APPLICATION_JSON).content("""
                        {"slug":"%s","displayName":"Ferretería Nueva","description":null,"enabled":true,
                         "safetyMarginMilli":1000,"lowStockMilli":3000}""".formatted(newSlug.toUpperCase(Locale.ROOT)))).andReturn();
        assertThat(changed.getResponse().getStatus()).isEqualTo(200);
        assertThat(JSON.readTree(changed.getResponse().getContentAsString()).get("slug").asString()).isEqualTo(newSlug);

        assertThat(status(put("/storefront/products/" + drill).with(token(business, "owner"))
                .contentType(MediaType.APPLICATION_JSON).content("{\"category\":\"Eléctricas\"}"))).isEqualTo(200);
        assertThat(names(ok("/public/storefronts/" + newSlug + "/products"))).containsExactly("Taladro");
        assertThat(availability(newSlug, drill)).as("never received").isEqualTo("out_of_stock");

        JsonNode listed = JSON.readTree(mvc.perform(get("/storefront/products?published=true").with(token(business, "owner")))
                .andReturn().getResponse().getContentAsString());
        assertThat(listed).hasSize(1);
        assertThat(listed.get(0).get("published").asBoolean()).isTrue();

        assertThat(status(delete("/storefront/products/" + drill).with(token(business, "owner")))).isEqualTo(204);
        assertThat(names(ok("/public/storefronts/" + newSlug + "/products"))).as("the kept answer is forgotten").isEmpty();
        assertThat(status(delete("/storefront/products/" + drill).with(token(business, "owner")))).as("idempotent").isEqualTo(204);

        assertThat(admin.queryForObject("""
                SELECT count(*) FROM audit_log WHERE tenant_id = ?
                   AND action IN ('storefront.settings.changed', 'storefront.product.published', 'storefront.product.unpublished')
                """, Integer.class, business)).isEqualTo(3);
    }

    @Test
    void aTakenSlugBadFieldsAndForeignProductsAreRefused() throws Exception {
        assertThat(status(put("/storefront/settings").with(token(otherTenant, "owner")).contentType(MediaType.APPLICATION_JSON)
                .content(settingsJson(slug, true)))).as("taken by the first business").isEqualTo(409);
        assertThat(status(put("/storefront/settings").with(token(otherTenant, "owner")).contentType(MediaType.APPLICATION_JSON)
                .content(settingsJson("x", true)))).isEqualTo(422);
        assertThat(status(put("/storefront/products/" + hammer).with(token(otherTenant, "owner"))
                .contentType(MediaType.APPLICATION_JSON).content("{}"))).as("another business's product").isEqualTo(404);
        assertThat(status(put("/storefront/products/" + otherProduct).with(token(otherTenant, "owner"))
                .contentType(MediaType.APPLICATION_JSON).content("{\"imageUrl\":\"javascript:alert(1)\"}"))).isEqualTo(422);
    }

    @Test
    void onlyTheOwnerManagesTheStorefront() throws Exception {
        for (String role : new String[] {"manager", "cashier"}) {
            assertThat(status(get("/storefront/settings").with(token(tenant, role)))).as(role).isEqualTo(403);
            assertThat(status(put("/storefront/settings").with(token(tenant, role)).contentType(MediaType.APPLICATION_JSON)
                    .content(settingsJson(slug, false)))).as(role).isEqualTo(403);
            assertThat(status(put("/storefront/products/" + hammer).with(token(tenant, role))
                    .contentType(MediaType.APPLICATION_JSON).content("{}"))).as(role).isEqualTo(403);
            assertThat(status(delete("/storefront/products/" + hammer).with(token(tenant, role)))).as(role).isEqualTo(403);
        }
        assertThat(status(get("/storefront/settings"))).as("no session").isEqualTo(401);
    }

    // --- helpers ----------------------------------------------------------------------------------------------

    private static void assertNoForbiddenKey(JsonNode node, String path) {
        if (node.isObject()) {
            for (String name : node.propertyNames()) {
                assertThat(FORBIDDEN_KEYS).as(path + " has the key " + name).doesNotContain(name.toLowerCase(Locale.ROOT));
                assertNoForbiddenKey(node.get(name), path);
            }
        } else if (node.isArray()) {
            node.forEach(child -> assertNoForbiddenKey(child, path));
        }
    }

    private String availability(UUID product) throws Exception {
        return availability(slug, product);
    }

    private String availability(String storefront, UUID product) throws Exception {
        return ok("/public/storefronts/" + storefront + "/products/" + product).get("availability").asString();
    }

    private static List<String> names(JsonNode page) {
        return page.get("items").findValuesAsString("name");
    }

    private JsonNode ok(String path) throws Exception {
        return ok(get(path));
    }

    private JsonNode ok(MockHttpServletRequestBuilder request) throws Exception {
        MvcResult result = mvc.perform(request).andReturn();
        assertThat(result.getResponse().getStatus()).as(result.getRequest().getRequestURI()).isEqualTo(200);
        return JSON.readTree(result.getResponse().getContentAsString());
    }

    private int status(org.springframework.test.web.servlet.RequestBuilder request) throws Exception {
        return mvc.perform(request).andReturn().getResponse().getStatus();
    }

    private static String settingsJson(String storefront, boolean enabled) {
        return """
                {"slug":"%s","displayName":"Tienda","description":null,"enabled":%s,"safetyMarginMilli":0,"lowStockMilli":3000}
                """.formatted(storefront, enabled);
    }

    private UUID product(UUID business, String name, String unit, long priceE4, Long costE6) {
        UUID id = Uuid7.next();
        // Through the application role, so the catalog triggers run as in production.
        TenantContext.runAs(business, () -> transaction.executeWithoutResult(status -> app.update("""
                INSERT INTO product (id, name, unit, idempotency_key, unit_price_e4, unit_cost_e6)
                VALUES (?, ?, ?, ?, ?, ?)""", id, name, unit, Uuid7.next(), priceE4, costE6)));
        return id;
    }

    private void receive(UUID business, UUID product, long milli) {
        admin.update("""
                INSERT INTO stock_receipt (tenant_id, id, op_id, product_id, source, quantity_milli, unit_cost_e6, occurred_at)
                VALUES (?, ?, ?, ?, 'purchase', ?, 1000000, ?)""", business, Uuid7.next(), Uuid7.next(), product, milli,
                java.sql.Timestamp.from(Instant.parse("2026-12-20T16:00:00Z")));
    }

    private void waste(UUID business, UUID product, long milli) {
        admin.update("""
                INSERT INTO stock_movement (tenant_id, id, op_id, product_id, type, quantity_milli, reason, user_id, occurred_at)
                VALUES (?, ?, ?, ?, 'waste', ?, 'Se cortó mal', ?, now())""", business, Uuid7.next(), Uuid7.next(), product,
                milli, Uuid7.next());
    }

    private void settings(UUID business, String storefront, boolean enabled, long margin, long lowStock) {
        settings(business, storefront, enabled, margin, lowStock, "Tienda");
    }

    /** Through the service, so the answers the public side kept are forgotten as in production. */
    private void settings(UUID business, String storefront, boolean enabled, long margin, long lowStock, String name) {
        TenantContext.runAs(business, () -> settingsService.change(
                new StorefrontSettings.Settings(storefront, name, null, enabled, margin, lowStock), Uuid7.next()));
    }

    private void publish(UUID business, UUID product, String category, String description, String imageUrl, Long margin) {
        TenantContext.runAs(business, () -> settingsService.publish(product,
                new StorefrontSettings.Publication(category, description, imageUrl, margin), Uuid7.next()));
    }

    @Autowired
    private StorefrontSettings settingsService;

    private JwtRequestPostProcessor token(UUID business, String role) {
        String subject = role + "-" + business;
        admin.update("INSERT INTO app_user (id, tenant_id, display_name, role, idp_subject) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING",
                Uuid7.next(), business, role, role, subject);
        return jwt().jwt(token -> token.subject(subject).claim("tenant_id", business.toString()).claim("aal", "aal2"));
    }
}
