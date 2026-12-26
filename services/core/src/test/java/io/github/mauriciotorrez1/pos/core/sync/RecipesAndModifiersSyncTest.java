package io.github.mauriciotorrez1.pos.core.sync;

import static io.github.mauriciotorrez1.pos.core.sync.SyncFixtures.JSON;
import static io.github.mauriciotorrez1.pos.core.sync.SyncFixtures.batch;
import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.jwt;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import io.github.mauriciotorrez1.pos.core.CoreApplication;
import io.github.mauriciotorrez1.pos.core.inventory.InventoryValuation;
import io.github.mauriciotorrez1.pos.db.PostgresTestConfiguration;
import io.github.mauriciotorrez1.pos.id.Uuid7;
import io.github.mauriciotorrez1.pos.security.DeviceFixtures;
import io.github.mauriciotorrez1.pos.tenant.TenantContext;
import java.util.Map;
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
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.node.ArrayNode;
import tools.jackson.databind.node.ObjectNode;

/**
 * Recipes, ingredients and modifiers of the ice-cream shop (F4-13, F4-14, ADR 0152), on real PostgreSQL with row-level
 * security and the real HTTP layer: the owner saves them in the panel and they go down the change feed inside the
 * product; a sale keeps its options and takes its ingredients out of the stock; a return puts back its share; and a
 * promotion is checked on the price of the product alone.
 */
@SpringBootTest(classes = CoreApplication.class)
@AutoConfigureMockMvc
@Import(PostgresTestConfiguration.class)
class RecipesAndModifiersSyncTest {

    private static final String OCCURRED_AT = "2027-03-01T17:00:00.000Z";

    @Autowired
    private MockMvc mvc;

    @Autowired
    @Qualifier("adminJdbc")
    private JdbcTemplate admin;

    @Autowired
    private InventoryValuation valuation;

    private final UUID tenant = Uuid7.next();
    private final UUID register = Uuid7.next();
    private final UUID owner = Uuid7.next();
    private String credential;

    @BeforeEach
    void seed() {
        admin.update("INSERT INTO tenant (id, name) VALUES (?, 'Heladería de prueba')", tenant);
        credential = DeviceFixtures.enroll(admin, tenant, register);
    }

    @Test
    void theOwnerSavesARecipeAndModifiersAndTheProductCarriesThemDownTheFeed() throws Exception {
        UUID flour = createProduct("Harina", "kilogram");
        UUID cone = createProduct("Cono", "piece");
        UUID waffle = createProduct("Waffle", "piece");
        UUID group = Uuid7.next();
        UUID nutella = Uuid7.next();
        ObjectNode body = composition(true);
        recipe(body).add(ingredient(flour, 80));
        ObjectNode toppings = group(body, group, "Toppings", 1, 2);
        option(toppings, nutella, "Nutella", 1500).putArray("ingredients").add(ingredient(cone, 1000));
        option(toppings, Uuid7.next(), "Chamoy", 0);

        MvcResult saved = save(waffle, body, "owner");

        assertThat(saved.getResponse().getStatus()).isEqualTo(200);
        JsonNode stored = JSON.readTree(saved.getResponse().getContentAsString());
        assertThat(stored.get("recipe").get(0).get("name").asString()).isEqualTo("Harina");
        assertThat(stored.get("recipe").get(0).get("unit").asString()).isEqualTo("kilogram");
        JsonNode published = lastPublished(waffle);
        assertThat(published.get("sellable").asBoolean()).isTrue();
        assertThat(published.get("recipe").get(0).get("quantityMilli").asLong()).isEqualTo(80);
        JsonNode options = published.get("modifierGroups").get(0).get("options");
        assertThat(options.get(0).get("id").asString()).isEqualTo(nutella.toString());
        assertThat(options.get(0).get("priceCents").asLong()).isEqualTo(1500);
        assertThat(options.get(0).get("ingredients").get(0).get("unit").asString()).isEqualTo("piece");
        assertThat(lastPublished(flour).get("recipe")).as("every product carries the three fields").isEmpty();
        assertThat(mvc.perform(get("/products/{id}/composition", waffle).with(token("cashier"))).andReturn().getResponse()
                .getContentAsString()).isEqualTo(saved.getResponse().getContentAsString());
        assertThat(count("SELECT count(*) FROM audit_log WHERE tenant_id = ? AND action = 'product.composition_set'")).isEqualTo(1);

        assertThat(save(waffle, composition(true), "owner").getResponse().getStatus()).isEqualTo(200);
        assertThat(lastPublished(waffle).get("modifierGroups")).as("a save with empty lists removes them").isEmpty();
        assertThat(count("SELECT count(*) FROM product_modifier_option WHERE tenant_id = ?")).isZero();
    }

    @Test
    void anIngredientThatIsNotSoldGoesDownAsNotSellable() throws Exception {
        UUID strawberry = createProduct("Fresa", "kilogram");

        assertThat(save(strawberry, composition(false), "owner").getResponse().getStatus()).isEqualTo(200);

        assertThat(lastPublished(strawberry).get("sellable").asBoolean()).isFalse();
    }

    @Test
    void onlyWhoChangesPricesSavesIt() throws Exception {
        UUID waffle = createProduct("Waffle", "piece");

        for (String role : new String[] {"manager", "cashier"}) {
            assertThat(save(waffle, composition(false), role).getResponse().getStatus()).as(role).isEqualTo(403);
        }
        assertThat(admin.queryForObject("SELECT sellable FROM product WHERE tenant_id = ? AND id = ?", Boolean.class, tenant, waffle)).isTrue();
    }

    @Test
    void aCompositionThatBreaksARuleChangesNothing() throws Exception {
        UUID flour = createProduct("Harina", "kilogram");
        UUID cone = createProduct("Cono", "piece");
        UUID iceCream = createProduct("Helado a granel", "kilogram");
        UUID crepe = createProduct("Crepa", "piece");
        UUID waffle = createProduct("Waffle", "piece");
        ObjectNode crepeRecipe = composition(true);
        recipe(crepeRecipe).add(ingredient(flour, 80));
        assertThat(save(crepe, crepeRecipe, "owner").getResponse().getStatus()).isEqualTo(200);

        ObjectNode byTheKilo = composition(true);
        recipe(byTheKilo).add(ingredient(flour, 80));
        ObjectNode halfACone = composition(true);
        recipe(halfACone).add(ingredient(cone, 500));
        ObjectNode nested = composition(true);
        recipe(nested).add(ingredient(crepe, 1000));
        ObjectNode itself = composition(true);
        recipe(itself).add(ingredient(waffle, 1000));
        ObjectNode notSold = composition(false);
        recipe(notSold).add(ingredient(flour, 80));
        ObjectNode tooMany = composition(true);
        option(group(tooMany, Uuid7.next(), "Toppings", 2, 2), Uuid7.next(), "Nutella", 1500);
        ObjectNode notV4 = composition(true);
        option(group(notV4, UUID.randomUUID(), "Toppings", 0, 1), Uuid7.next(), "Nutella", 1500);

        assertThat(save(iceCream, byTheKilo, "owner").getResponse().getStatus()).as("by the kilo").isEqualTo(400);
        for (Map.Entry<String, ObjectNode> refused : Map.of("half a cone", halfACone, "a nested recipe", nested, "itself", itself,
                "not sold", notSold, "more options than it has", tooMany, "an id that is not a UUIDv7", notV4).entrySet()) {
            assertThat(save(waffle, refused.getValue(), "owner").getResponse().getStatus()).as(refused.getKey()).isEqualTo(400);
        }
        ObjectNode flourWithRecipe = composition(true);
        recipe(flourWithRecipe).add(ingredient(cone, 1000));
        assertThat(save(flour, flourWithRecipe, "owner").getResponse().getStatus()).as("an ingredient of another").isEqualTo(400);
        assertThat(count("SELECT count(*) FROM product_recipe_item WHERE tenant_id = ?")).isEqualTo(1);
    }

    @Test
    void aSaleKeepsItsOptionsAndTakesOnlyTheIngredientsOfALineMadeToOrder() throws Exception {
        UUID crepe = Uuid7.next();
        UUID waffle = Uuid7.next();
        UUID flour = Uuid7.next();
        UUID nutella = Uuid7.next();
        UUID option = Uuid7.next();
        ObjectNode sale = sale(Uuid7.next());
        ObjectNode crepeLine = line(sale, crepe, "Crepa de fresa", 2000, 13_000);
        crepeLine.put("madeToOrder", true);
        crepeLine.putArray("ingredients").add(taken(flour, "kilogram", 160));
        ObjectNode waffleLine = line(sale, waffle, "Waffle", 1000, 8_500);
        waffleLine.putArray("modifiers").add(modifier(option, "Nutella", 1500));
        waffleLine.putArray("ingredients").add(taken(nutella, "kilogram", 30));
        // No rule applied: the base is the whole line, and the core checks the price of the waffle alone (ADR 0152).
        waffleLine.putObject("promotion").put("baseAmountCents", 8_500).putArray("discounts");

        assertThat(push(operation("sale.completed", sale))).isEqualTo("accepted");

        assertThat(admin.queryForObject("SELECT made_to_order FROM sale_line WHERE tenant_id = ? AND product_id = ?", Boolean.class, tenant, crepe))
                .isTrue();
        assertThat(admin.queryForMap("SELECT option_id, group_name, option_name, price_cents FROM sale_line_modifier WHERE tenant_id = ?", tenant))
                .containsEntry("option_id", option).containsEntry("option_name", "Nutella").containsEntry("price_cents", 1500L);
        assertThat(stockOf(crepe)).as("a crepe made to order does not leave its own stock").isZero();
        assertThat(stockOf(flour)).isEqualTo(-160);
        assertThat(stockOf(waffle)).as("a waffle without a recipe leaves as before").isEqualTo(-1000);
        assertThat(stockOf(nutella)).isEqualTo(-30);
        assertThat(count("SELECT count(*) FROM promotion_discrepancy WHERE tenant_id = ?")).as("the option is not discounted").isZero();
    }

    @Test
    void aReturnPutsBackItsShareOfTheIngredientsAndNeverMore() throws Exception {
        UUID crepe = Uuid7.next();
        UUID flour = Uuid7.next();
        UUID saleId = Uuid7.next();
        ObjectNode sale = sale(saleId);
        ObjectNode crepeLine = line(sale, crepe, "Crepa de fresa", 2000, 13_000);
        crepeLine.put("madeToOrder", true);
        crepeLine.putArray("ingredients").add(taken(flour, "kilogram", 160));
        assertThat(push(operation("sale.completed", sale))).isEqualTo("accepted");
        UUID lineId = UUID.fromString(crepeLine.get("id").asString());

        assertThat(push(operation("return.registered", returned(saleId, lineId, flour, 80)))).isEqualTo("accepted");
        assertThat(stockOf(flour)).isEqualTo(-80);
        assertThat(stockOf(crepe)).isZero();

        assertThat(push(operation("return.registered", returned(saleId, lineId, flour, 90))))
                .as("more flour than the line took").isEqualTo("quarantined");
        assertThat(stockOf(flour)).isEqualTo(-80);
    }

    @Test
    void aLineThatCostsLessThanItsOptionsGoesToQuarantine() throws Exception {
        ObjectNode sale = sale(Uuid7.next());
        line(sale, Uuid7.next(), "Waffle", 1000, 10).putArray("modifiers").add(modifier(Uuid7.next(), "Nutella", 1500));

        assertThat(push(operation("sale.completed", sale))).isEqualTo("quarantined");
    }

    private UUID createProduct(String name, String unit) throws Exception {
        UUID productId = Uuid7.next();
        ObjectNode payload = JSON.createObjectNode();
        payload.put("productId", productId.toString());
        payload.put("name", name);
        payload.put("unit", unit);
        payload.put("unitPriceE4", 700_000);
        payload.put("taxFactor", "rate");
        payload.put("taxRateBp", 1600);
        payload.putNull("unitCostE6");
        payload.putArray("barcodes");
        payload.put("isActive", true);
        payload.putNull("initialStock");
        payload.put("createdBy", owner.toString());
        payload.put("authorizedBy", owner.toString());
        assertThat(push(operation("product.created", payload))).isEqualTo("accepted");
        return productId;
    }

    private static ObjectNode composition(boolean sellable) {
        ObjectNode body = JSON.createObjectNode();
        body.put("sellable", sellable);
        body.putArray("recipe");
        body.putArray("modifierGroups");
        return body;
    }

    private static ArrayNode recipe(ObjectNode body) {
        return (ArrayNode) body.get("recipe");
    }

    private static ObjectNode ingredient(UUID ingredientId, long quantityMilli) {
        return JSON.createObjectNode().put("ingredientId", ingredientId.toString()).put("quantityMilli", quantityMilli);
    }

    private static ObjectNode group(ObjectNode body, UUID id, String name, int min, int max) {
        ObjectNode group = ((ArrayNode) body.get("modifierGroups")).addObject();
        group.put("id", id.toString());
        group.put("name", name);
        group.put("minSelections", min);
        group.put("maxSelections", max);
        group.putArray("options");
        return group;
    }

    private static ObjectNode option(ObjectNode group, UUID id, String name, long priceCents) {
        ObjectNode option = ((ArrayNode) group.get("options")).addObject();
        option.put("id", id.toString());
        option.put("name", name);
        option.put("priceCents", priceCents);
        return option;
    }

    private MvcResult save(UUID productId, ObjectNode body, String role) throws Exception {
        return mvc.perform(put("/products/{id}/composition", productId).with(token(role))
                .contentType(MediaType.APPLICATION_JSON).content(body.toString())).andReturn();
    }

    private JwtRequestPostProcessor token(String role) {
        String subject = role + "-" + tenant;
        admin.update("INSERT INTO app_user (id, tenant_id, display_name, role, idp_subject) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING",
                Uuid7.next(), tenant, role, role, subject);
        // aal2: the session passed the second factor, which Supabase Auth requires of an owner (ADR 0118).
        return jwt().jwt(token -> token.subject(subject).claim("tenant_id", tenant.toString()).claim("aal", "aal2"));
    }

    private JsonNode lastPublished(UUID productId) throws Exception {
        return JSON.readTree(admin.queryForObject("""
                SELECT payload::text FROM sync_change WHERE tenant_id = ? AND entity_id = ? ORDER BY seq DESC LIMIT 1
                """, String.class, tenant, productId));
    }

    /** A sale without lines yet; {@link #line} adds them and keeps the totals adding up. */
    private static ObjectNode sale(UUID saleId) {
        ObjectNode payload = JSON.createObjectNode();
        payload.put("saleId", saleId.toString());
        payload.put("folio", 1);
        payload.putNull("cashSessionId");
        payload.putNull("cashierId");
        payload.put("completedAt", OCCURRED_AT);
        payload.put("subtotalCents", 0);
        payload.put("taxCents", 0);
        payload.put("totalCents", 0);
        payload.putArray("lines");
        payload.putArray("payments");
        return payload;
    }

    /** A line of an exempt product by the piece, so its total is its subtotal, paid in cash. */
    private static ObjectNode line(ObjectNode sale, UUID productId, String name, long quantityMilli, long totalCents) {
        ArrayNode lines = (ArrayNode) sale.get("lines");
        ObjectNode line = lines.addObject();
        line.put("id", Uuid7.next().toString());
        line.put("lineNumber", lines.size());
        line.put("productId", productId.toString());
        line.put("productName", name);
        line.put("unit", "piece");
        line.put("quantityMilli", quantityMilli);
        line.put("unitPriceE4", totalCents * 100 * 1000 / quantityMilli);
        line.put("taxFactor", "exempt");
        line.put("taxRateBp", 0);
        line.put("subtotalCents", totalCents);
        line.put("taxCents", 0);
        line.put("lineTotalCents", totalCents);
        long total = sale.get("totalCents").asLong() + totalCents;
        sale.put("subtotalCents", total);
        sale.put("totalCents", total);
        ObjectNode payment = ((ArrayNode) sale.get("payments")).addObject();
        payment.put("id", Uuid7.next().toString());
        payment.put("method", "cash");
        payment.put("amountCents", totalCents);
        payment.putNull("reference");
        return line;
    }

    private static ObjectNode modifier(UUID optionId, String name, long priceCents) {
        return JSON.createObjectNode().put("optionId", optionId.toString()).put("groupName", "Toppings")
                .put("optionName", name).put("priceCents", priceCents);
    }

    private static ObjectNode taken(UUID productId, String unit, long quantityMilli) {
        return JSON.createObjectNode().put("productId", productId.toString()).put("unit", unit).put("quantityMilli", quantityMilli);
    }

    /** A return of one crepe of the line, giving back the flour named. */
    private ObjectNode returned(UUID saleId, UUID saleLineId, UUID flour, long flourMilli) {
        ObjectNode payload = JSON.createObjectNode();
        payload.put("returnId", Uuid7.next().toString());
        payload.put("saleId", saleId.toString());
        payload.put("cashSessionId", Uuid7.next().toString());
        payload.put("requestedBy", owner.toString());
        payload.put("authorizedBy", owner.toString());
        payload.put("reason", "Se cayó");
        payload.put("totalCents", 6_500);
        ObjectNode line = payload.putArray("lines").addObject();
        line.put("id", Uuid7.next().toString());
        line.put("saleLineId", saleLineId.toString());
        line.put("quantityMilli", 1000);
        line.put("refundCents", 6_500);
        line.putArray("ingredients").add(taken(flour, "kilogram", flourMilli));
        payload.putArray("refunds").addObject().put("id", Uuid7.next().toString()).put("method", "cash")
                .put("amountCents", 6_500).putNull("reference");
        return payload;
    }

    private long stockOf(UUID productId) {
        return TenantContext.callAs(tenant, () -> valuation.costOf(productId)).quantityMilli();
    }

    private int count(String sql) {
        Integer value = admin.queryForObject(sql, Integer.class, tenant);
        return value == null ? 0 : value;
    }

    private static ObjectNode operation(String type, ObjectNode payload) {
        return SyncFixtures.operation(Uuid7.next(), type, payload);
    }

    private String push(ObjectNode operation) throws Exception {
        String body = mvc.perform(post("/sync/push").with(DeviceFixtures.device(credential))
                        .contentType(MediaType.APPLICATION_JSON).content(batch(register, operation).toString()))
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString();
        return JSON.readTree(body).get("results").get(0).get("status").asString();
    }
}
