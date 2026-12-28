package io.github.mauriciotorrez1.pos.core.integrations;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.jwt;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;

import io.github.mauriciotorrez1.pos.core.CoreApplication;
import io.github.mauriciotorrez1.pos.db.PostgresTestConfiguration;
import io.github.mauriciotorrez1.pos.id.Uuid7;
import io.github.mauriciotorrez1.pos.security.EndpointPermissions;
import io.github.mauriciotorrez1.pos.security.EndpointRule;
import io.github.mauriciotorrez1.pos.tenant.TenantContext;
import java.util.UUID;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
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
import org.springframework.transaction.support.TransactionTemplate;

/**
 * The API keys and the public API over the real HTTP layer, filters and database (F4-10, ADR 0157): a key is shown once
 * and stored as a hash, opens only its scopes and its business, stops at once when revoked and is rate limited; only
 * the owner manages keys and webhooks, and a webhook URL must be HTTPS and public.
 */
@SpringBootTest(classes = CoreApplication.class)
@AutoConfigureMockMvc
@Import(PostgresTestConfiguration.class)
class IntegrationsApiTest {

    private static final Pattern SECRET = Pattern.compile("\"secret\":\"([^\"]+)\"");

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
    private UUID product;
    private UUID otherProduct;
    private UUID sale;

    @BeforeEach
    void seed() {
        for (UUID business : new UUID[] {tenant, otherTenant}) {
            admin.update("INSERT INTO tenant (id, name) VALUES (?, 'Negocio')", business);
            admin.update("INSERT INTO branch (id, tenant_id, code, name, is_main) VALUES (?, ?, 'MATRIZ', 'Principal', true)", Uuid7.next(), business);
        }
        product = product(tenant, "Martillo de uña 16 oz", 1_890_000);
        otherProduct = product(otherTenant, "Producto de otro negocio", 100_000);
        admin.update("INSERT INTO product_code (tenant_id, code, product_id, kind) VALUES (?, '7501234567890', ?, 'barcode')", tenant, product);
        admin.update("""
                INSERT INTO stock_receipt (tenant_id, id, op_id, product_id, source, quantity_milli, unit_cost_e6, occurred_at)
                VALUES (?, ?, ?, ?, 'purchase', 12000, 90000000, now())""", tenant, Uuid7.next(), Uuid7.next(), product);
        sale = Uuid7.next();
        admin.update("""
                INSERT INTO sale (tenant_id, id, op_id, register_id, folio, completed_at, subtotal_cents, tax_cents, total_cents)
                VALUES (?, ?, ?, ?, 41, now(), 16293, 2607, 18900)""", tenant, sale, Uuid7.next(), Uuid7.next());
        admin.update("""
                INSERT INTO sale_line (tenant_id, id, sale_id, line_number, product_id, product_name, unit, quantity_milli,
                    unit_price_e4, tax_factor, tax_rate_bp, subtotal_cents, tax_cents, line_total_cents)
                VALUES (?, ?, ?, 1, ?, 'Martillo de uña 16 oz', 'piece', 1000, 1890000, 'rate', 1600, 16293, 2607, 18900)""",
                tenant, Uuid7.next(), sale, product);
        admin.update("INSERT INTO sale_payment (tenant_id, id, sale_id, method, amount_cents) VALUES (?, ?, ?, 'cash', 18900)",
                tenant, Uuid7.next(), sale);
    }

    @Test
    void onlyTheOwnerManagesKeysAndWebhooks() throws Exception {
        for (String role : new String[] {"manager", "cashier"}) {
            assertThat(status(mvc.perform(get("/api-keys").with(token(tenant, role))).andReturn())).isEqualTo(403);
            assertThat(status(createKey(tenant, role, Uuid7.next(), "Tienda", "catalog:read"))).isEqualTo(403);
            assertThat(status(mvc.perform(get("/webhooks").with(token(tenant, role))).andReturn())).isEqualTo(403);
        }
    }

    @Test
    void aKeyIsShownOnceStoredAsAHashAuditedAndItsIdIsTheIdempotencyKey() throws Exception {
        UUID id = Uuid7.next();
        MvcResult created = createKey(tenant, "owner", id, "Tienda en línea", "catalog:read");
        assertThat(status(created)).isEqualTo(201);
        String key = secretOf(created);
        assertThat(key).startsWith("posk_" + tenant + "_");

        String listed = body(mvc.perform(get("/api-keys").with(token(tenant, "owner"))).andReturn());
        assertThat(listed).contains(id.toString(), "\"prefix\":\"" + ApiKeyToken.prefixOf(key) + "\"", "\"scopes\":[\"catalog:read\"]")
                .doesNotContain(key.substring(42));
        assertThat(admin.queryForObject("SELECT key_hash FROM api_key WHERE id = ?", String.class, id)).isEqualTo(ApiKeyToken.hash(key));
        assertThat(admin.queryForObject("SELECT count(*) FROM api_key WHERE row_to_json(api_key)::text LIKE ?", Long.class,
                "%" + key.substring(50) + "%")).as("the secret is stored nowhere").isZero();

        MvcResult replayed = createKey(tenant, "owner", id, "Tienda en línea", "catalog:read");
        assertThat(status(replayed)).isEqualTo(200);
        assertThat(body(replayed)).contains("\"secret\":null", "\"replayed\":true");
        assertThat(status(createKey(tenant, "owner", id, "Otro nombre", "catalog:read"))).isEqualTo(409);
        assertThat(status(createKey(tenant, "owner", UUID.randomUUID(), "Sin UUIDv7", "catalog:read"))).isEqualTo(422);
        assertThat(status(createKey(tenant, "owner", Uuid7.next(), "Alcance raro", "orders:write"))).isEqualTo(422);
        assertThat(admin.queryForList("SELECT action FROM audit_log WHERE tenant_id = ? AND entity_type = 'api_key'", String.class, tenant))
                .containsExactly("api_key.created");
    }

    @Test
    void aKeyReadsOnlyWhatItsScopesAllow() throws Exception {
        String catalog = issueKey(tenant, "catalog:read");
        assertThat(body(callWithKey(catalog, "/api/v1/products")))
                .contains(product.toString(), "\"name\":\"Martillo de uña 16 oz\"", "\"unitPriceE4\":1890000", "\"codes\":[\"7501234567890\"]",
                        "\"nextCursor\":null");
        assertThat(body(callWithKey(catalog, "/api/v1/products/" + product))).contains("\"taxRateBp\":1600");
        assertThat(status(callWithKey(catalog, "/api/v1/stock"))).isEqualTo(403);
        assertThat(status(callWithKey(catalog, "/api/v1/sales"))).isEqualTo(403);

        String stockAndSales = issueKey(tenant, "stock:read\",\"sales:read");
        assertThat(body(callWithKey(stockAndSales, "/api/v1/stock?productId=" + product))).contains("\"totalMilli\":12000");
        assertThat(body(callWithKey(stockAndSales, "/api/v1/sales"))).contains(sale.toString(), "\"totalCents\":18900", "\"lines\":[]");
        assertThat(body(callWithKey(stockAndSales, "/api/v1/sales/" + sale)))
                .contains("\"quantityMilli\":1000", "\"lineTotalCents\":18900", "\"method\":\"cash\"");
        assertThat(status(callWithKey(stockAndSales, "/api/v1/products"))).isEqualTo(403);
        assertThat(status(callWithKey(stockAndSales, "/api/v1/sales?from=yesterday"))).isEqualTo(422);
        assertThat(status(callWithKey(stockAndSales, "/api/v1/sales?limit=500"))).isEqualTo(422);
        assertThat(admin.queryForObject("SELECT count(*) FROM api_key WHERE tenant_id = ? AND last_used_at IS NOT NULL", Long.class, tenant))
                .isEqualTo(2L);
    }

    @Test
    void theProductsPageByCursor() throws Exception {
        product(tenant, "Pinzas de presión", 2_500_000);
        String key = issueKey(tenant, "catalog:read");
        String first = body(callWithKey(key, "/api/v1/products?limit=1"));
        Matcher cursor = Pattern.compile("\"nextCursor\":\"([^\"]+)\"").matcher(first);
        assertThat(cursor.find()).isTrue();
        assertThat(cursor.group(1)).isEqualTo(product.toString());

        String second = body(callWithKey(key, "/api/v1/products?limit=1&after=" + cursor.group(1)));
        assertThat(second).contains("Pinzas de presión", "\"nextCursor\":null").doesNotContain(product.toString());
    }

    @Test
    void aKeyStaysInItsBusinessAndCannotBeForgedForAnother() throws Exception {
        String key = issueKey(tenant, "catalog:read");
        assertThat(body(callWithKey(key, "/api/v1/products"))).doesNotContain(otherProduct.toString());
        assertThat(status(callWithKey(key, "/api/v1/products/" + otherProduct))).isEqualTo(404);

        String forged = key.replace(tenant.toString(), otherTenant.toString());
        assertThat(status(callWithKey(forged, "/api/v1/products"))).isEqualTo(401);
        String otherKey = issueKey(otherTenant, "catalog:read");
        assertThat(body(callWithKey(otherKey, "/api/v1/products"))).contains(otherProduct.toString()).doesNotContain(product.toString());
    }

    @Test
    void aKeyAnswersForItsOwnBusinessEvenWhenTheCallAlsoCarriesASessionOfAnother() throws Exception {
        String key = issueKey(tenant, "catalog:read");

        MvcResult answer = mvc.perform(get("/api/v1/products").with(token(otherTenant, "cashier"))
                .header("Authorization", "ApiKey " + key)).andReturn();

        assertThat(status(answer)).as(body(answer)).isEqualTo(200);
        assertThat(body(answer)).contains(product.toString()).doesNotContain(otherProduct.toString());
    }

    @Test
    void aRevokedMalformedOrMissingKeyIsRefusedAndAPersonCannotUseThePublicApi() throws Exception {
        UUID id = Uuid7.next();
        String key = secretOf(createKey(tenant, "owner", id, "Para revocar", "catalog:read"));
        assertThat(status(callWithKey(key, "/api/v1/products"))).isEqualTo(200);

        MvcResult revoked = mvc.perform(post("/api-keys/" + id + "/revoke").with(token(tenant, "owner"))).andReturn();
        assertThat(body(revoked)).contains("\"revokedAt\":\"");
        MvcResult refused = callWithKey(key, "/api/v1/products");
        assertThat(status(refused)).isEqualTo(401);
        assertThat(refused.getResponse().getHeader("WWW-Authenticate")).isEqualTo("ApiKey");
        assertThat(status(mvc.perform(post("/api-keys/" + id + "/revoke").with(token(tenant, "owner"))).andReturn())).isEqualTo(200);
        assertThat(admin.queryForList("SELECT action FROM audit_log WHERE tenant_id = ? AND entity_id = ?", String.class, tenant, id))
                .containsExactly("api_key.created", "api_key.revoked");
        assertThat(status(mvc.perform(post("/api-keys/" + Uuid7.next() + "/revoke").with(token(otherTenant, "owner"))).andReturn()))
                .isEqualTo(404);

        assertThat(status(callWithKey("posk_garbage", "/api/v1/products"))).isEqualTo(401);
        assertThat(status(mvc.perform(get("/api/v1/products")).andReturn())).isEqualTo(401);
        assertThat(status(mvc.perform(get("/api/v1/products").with(token(tenant, "owner"))).andReturn())).isEqualTo(403);
        assertThat(status(callWithKey(issueKey(tenant, "sales:read"), "/api-keys"))).as("a key opens nothing outside the API").isEqualTo(403);
    }

    @Test
    void aKeyOverItsAllowanceIsToldToWait() throws Exception {
        String key = issueKey(tenant, "catalog:read");
        for (int call = 0; call < 120; call++) {
            assertThat(status(callWithKey(key, "/api/v1/products/" + product))).isEqualTo(200);
        }
        MvcResult limited = callWithKey(key, "/api/v1/products/" + product);

        assertThat(status(limited)).isEqualTo(429);
        assertThat(limited.getResponse().getHeader("Retry-After")).isEqualTo("60");
        assertThat(status(callWithKey(issueKey(tenant, "catalog:read"), "/api/v1/products"))).as("per key").isEqualTo(200);
    }

    @Test
    void theContractIsOpenAndDescribesEveryEndpointOfTheApi() throws Exception {
        MvcResult contract = mvc.perform(get("/api/v1/openapi.yaml")).andReturn();
        assertThat(status(contract)).isEqualTo(200);
        String document = body(contract);
        assertThat(document).startsWith("openapi: 3.1.0");
        EndpointPermissions.RULES.stream().filter(rule -> rule.access() == EndpointRule.Access.API_KEY).forEach(rule ->
                assertThat(document).as(rule.pattern()).contains("  " + rule.pattern().substring("/api/v1".length()) + ":")
                        .contains("(" + rule.scope().id() + ")"));
    }

    @ParameterizedTest
    @ValueSource(strings = {"http://8.8.8.8/hook", "https://127.0.0.1/hook", "https://169.254.169.254/latest/meta-data/",
            "https://10.0.0.8/hook", "https://192.168.0.10/hook", "https://[::1]/hook", "https://localhost/hook",
            "https://metadata.google.internal/computeMetadata/v1/", "https://user:pw@8.8.8.8/hook"})
    void aWebhookMustPointAtAPublicHttpsUrl(String url) throws Exception {
        MvcResult refused = createWebhook(tenant, Uuid7.next(), url, "sale.completed");

        assertThat(status(refused)).isEqualTo(422);
        assertThat(admin.queryForObject("SELECT count(*) FROM webhook_endpoint WHERE tenant_id = ?", Long.class, tenant)).isZero();
    }

    @Test
    void aWebhookSecretIsShownOnceStoredEncryptedAndTheEndpointStaysInItsBusiness() throws Exception {
        UUID id = Uuid7.next();
        MvcResult created = createWebhook(tenant, id, "https://8.8.8.8/pos?token=abc", "product.updated");
        assertThat(status(created)).isEqualTo(201);
        String secret = secretOf(created);
        assertThat(secret).startsWith("whsec_");
        try {
            byte[] stored = admin.queryForObject("SELECT secret_ciphertext FROM webhook_endpoint WHERE id = ?", byte[].class, id);
            assertThat(new String(stored, java.nio.charset.StandardCharsets.ISO_8859_1)).doesNotContain(secret);
            assertThat(body(mvc.perform(get("/webhooks").with(token(tenant, "owner"))).andReturn())).contains(id.toString()).doesNotContain(secret);
            assertThat(admin.queryForObject("SELECT new_value::text FROM audit_log WHERE entity_id = ? AND action = 'webhook.created'",
                    String.class, id)).contains("8.8.8.8").doesNotContain("token=abc");

            assertThat(body(mvc.perform(get("/webhooks").with(token(otherTenant, "owner"))).andReturn())).isEqualTo("[]");
            assertThat(status(mvc.perform(get("/webhooks/" + id + "/deliveries").with(token(otherTenant, "owner"))).andReturn())).isEqualTo(404);
            assertThat(status(mvc.perform(post("/webhooks/" + id + "/rotate-secret").with(token(otherTenant, "owner"))).andReturn())).isEqualTo(404);

            MvcResult rotated = mvc.perform(post("/webhooks/" + id + "/rotate-secret").with(token(tenant, "owner"))).andReturn();
            assertThat(secretOf(rotated)).startsWith("whsec_").isNotEqualTo(secret);
        } finally {
            mvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete("/webhooks/" + id)
                    .with(token(tenant, "owner"))).andReturn();
        }
        assertThat(admin.queryForList("SELECT action FROM audit_log WHERE entity_id = ? ORDER BY created_at, id", String.class, id))
                .containsExactly("webhook.created", "webhook.secret_rotated", "webhook.deleted");
    }

    @Test
    void theNewTablesForceRowLevelSecurity() {
        assertThat(admin.queryForList("""
                SELECT relrowsecurity AND relforcerowsecurity FROM pg_class
                WHERE relname IN ('api_key', 'webhook_endpoint', 'webhook_event', 'webhook_delivery')""", Boolean.class))
                .containsExactly(true, true, true, true);
    }

    // --- helpers ----------------------------------------------------------------------------------------------

    private UUID product(UUID business, String name, long priceE4) {
        UUID id = Uuid7.next();
        TenantContext.runAs(business, () -> transaction.executeWithoutResult(status -> app.update("""
                INSERT INTO product (id, name, unit, idempotency_key, unit_price_e4) VALUES (?, ?, 'piece', ?, ?)""",
                id, name, Uuid7.next(), priceE4)));
        return id;
    }

    private String issueKey(UUID business, String scopes) throws Exception {
        MvcResult created = createKey(business, "owner", Uuid7.next(), "Llave " + Uuid7.next(), scopes);
        assertThat(status(created)).isEqualTo(201);
        return secretOf(created);
    }

    private MvcResult createKey(UUID business, String role, UUID id, String name, String scopes) throws Exception {
        return mvc.perform(post("/api-keys").with(token(business, role)).contentType(MediaType.APPLICATION_JSON)
                .content("{\"id\":\"" + id + "\",\"name\":\"" + name + "\",\"scopes\":[\"" + scopes + "\"]}")).andReturn();
    }

    private MvcResult createWebhook(UUID business, UUID id, String url, String event) throws Exception {
        return mvc.perform(post("/webhooks").with(token(business, "owner")).contentType(MediaType.APPLICATION_JSON)
                .content("{\"id\":\"" + id + "\",\"url\":\"" + url + "\",\"events\":[\"" + event + "\"]}")).andReturn();
    }

    private MvcResult callWithKey(String key, String path) throws Exception {
        return mvc.perform(get(path).header("Authorization", "ApiKey " + key)).andReturn();
    }

    private static String secretOf(MvcResult result) throws Exception {
        Matcher matcher = SECRET.matcher(body(result));
        assertThat(matcher.find()).as(body(result)).isTrue();
        return matcher.group(1);
    }

    private static String body(MvcResult result) throws Exception {
        return result.getResponse().getContentAsString(java.nio.charset.StandardCharsets.UTF_8);
    }

    private static int status(MvcResult result) {
        return result.getResponse().getStatus();
    }

    private JwtRequestPostProcessor token(UUID business, String role) {
        String subject = role + "-" + business;
        admin.update("INSERT INTO app_user (id, tenant_id, display_name, role, idp_subject) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING",
                Uuid7.next(), business, role, role, subject);
        return jwt().jwt(token -> token.subject(subject).claim("tenant_id", business.toString()).claim("aal", "aal2"));
    }
}
