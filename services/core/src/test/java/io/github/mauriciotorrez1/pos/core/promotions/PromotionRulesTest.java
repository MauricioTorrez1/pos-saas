package io.github.mauriciotorrez1.pos.core.promotions;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.jwt;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;

import com.networknt.schema.Schema;
import com.networknt.schema.SchemaLocation;
import com.networknt.schema.SchemaRegistry;
import com.networknt.schema.SpecificationVersion;
import io.github.mauriciotorrez1.pos.core.CoreApplication;
import io.github.mauriciotorrez1.pos.db.PostgresTestConfiguration;
import io.github.mauriciotorrez1.pos.id.Uuid7;
import java.util.List;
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
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ObjectNode;

/**
 * The promotion rules of a business (F3-10, ADR 0141): real PostgreSQL with row-level security, the real HTTP layer and
 * permissions, the audit log and the change feed the registers download.
 */
@SpringBootTest(classes = CoreApplication.class)
@AutoConfigureMockMvc
@Import(PostgresTestConfiguration.class)
class PromotionRulesTest {

    private static final JsonMapper JSON = JsonMapper.builder().build();
    private static final Schema PULL_SCHEMA = SchemaRegistry.withDefaultDialect(SpecificationVersion.DRAFT_2020_12)
            .getSchema(SchemaLocation.of("classpath:contracts/schemas/sync-pull-response.schema.json"));
    private static final String HAMMER = "0194f000-0000-7000-8000-0000000000a1";

    @Autowired
    private MockMvc mvc;

    @Autowired
    @Qualifier("adminJdbc")
    private JdbcTemplate admin;

    private final UUID tenant = Uuid7.next();
    private final UUID otherTenant = Uuid7.next();

    @BeforeEach
    void seed() {
        for (UUID business : new UUID[] {tenant, otherTenant}) {
            admin.update("INSERT INTO tenant (id, name) VALUES (?, 'Test business') ON CONFLICT DO NOTHING", business);
        }
    }

    @Test
    void theOwnerCreatesARuleThatIsAuditedAndPublishedToTheRegisters() throws Exception {
        UUID id = Uuid7.next();

        MvcResult created = create(tenant, "owner", id, tenPercent());

        assertThat(created.getResponse().getStatus()).isEqualTo(201);
        JsonNode body = JSON.readTree(created.getResponse().getContentAsString());
        assertThat(body.get("revision").longValue()).isEqualTo(1);
        assertThat(body.get("definition")).isEqualTo(tenPercent());
        assertThat(actions(id)).containsExactly("promotion.rule.created");
        assertThat(publishedRevisions(id)).containsExactly("1");
        assertThat(feedPageIsValid(tenant)).isTrue();
    }

    @Test
    void repeatingTheSameCreationReturnsTheSameRuleAndADifferentOneWithTheSameIdIsAConflict() throws Exception {
        UUID id = Uuid7.next();
        create(tenant, "owner", id, tenPercent());

        MvcResult repeated = create(tenant, "owner", id, tenPercent());
        MvcResult other = create(tenant, "owner", id, tenPercent().put("priority", 20));

        assertThat(repeated.getResponse().getStatus()).isEqualTo(200);
        assertThat(other.getResponse().getStatus()).isEqualTo(409);
        assertThat(other.getResponse().getContentAsString()).contains("rule_conflict");
        assertThat(actions(id)).containsExactly("promotion.rule.created");
        assertThat(publishedRevisions(id)).containsExactly("1");
    }

    @Test
    void aDefinitionThatTheRegisterWouldRejectIsRefusedWithTheSharedCode() throws Exception {
        Map<String, ObjectNode> refused = Map.of(
                "invalid_priority", tenPercent().put("priority", 1001),
                "stacking_not_supported", tenPercent().put("stackable", true),
                "unsupported_version", tenPercent().put("schemaVersion", 4),
                "invalid_validity", tenPercent().put("validFrom", "2027-05-31").put("validUntil", "2027-05-01"));
        for (Map.Entry<String, ObjectNode> entry : refused.entrySet()) {
            MvcResult result = create(tenant, "owner", Uuid7.next(), entry.getValue());

            assertThat(result.getResponse().getStatus()).as(entry.getKey()).isEqualTo(422);
            assertThat(JSON.readTree(result.getResponse().getContentAsString()).get("code").asString()).isEqualTo(entry.getKey());
        }
        MvcResult notVersion7 = create(tenant, "owner", UUID.randomUUID(), tenPercent());
        assertThat(notVersion7.getResponse().getStatus()).isEqualTo(422);
        assertThat(notVersion7.getResponse().getContentAsString()).contains("invalid_id");
        assertThat(rows(tenant)).isZero();
    }

    @Test
    void onlyTheOwnerSeesOrChangesTheRules() throws Exception {
        UUID id = Uuid7.next();
        create(tenant, "owner", id, tenPercent());
        for (String role : new String[] {"manager", "cashier"}) {
            assertThat(mvc.perform(get("/promotions/rules").with(token(tenant, role))).andReturn().getResponse().getStatus())
                    .isEqualTo(403);
            assertThat(create(tenant, role, Uuid7.next(), tenPercent()).getResponse().getStatus()).isEqualTo(403);
            assertThat(update(tenant, role, id, 1, tenPercent().put("priority", 5)).getResponse().getStatus()).isEqualTo(403);
            assertThat(mvc.perform(delete("/promotions/rules/" + id).with(token(tenant, role))).andReturn().getResponse()
                    .getStatus()).isEqualTo(403);
        }
        assertThat(rows(tenant)).isEqualTo(1);
    }

    @Test
    void aChangeNamesTheRevisionItWasMadeOverAndRepeatingItChangesNothing() throws Exception {
        UUID id = Uuid7.next();
        create(tenant, "owner", id, tenPercent());

        MvcResult changed = update(tenant, "owner", id, 1, tenPercent().put("priority", 20));
        MvcResult repeated = update(tenant, "owner", id, 1, tenPercent().put("priority", 20));
        MvcResult stale = update(tenant, "owner", id, 1, tenPercent().put("priority", 30));

        assertThat(changed.getResponse().getStatus()).isEqualTo(200);
        assertThat(JSON.readTree(changed.getResponse().getContentAsString()).get("revision").longValue()).isEqualTo(2);
        assertThat(repeated.getResponse().getStatus()).isEqualTo(200);
        assertThat(stale.getResponse().getStatus()).isEqualTo(409);
        assertThat(actions(id)).containsExactly("promotion.rule.created", "promotion.rule.updated");
        assertThat(publishedRevisions(id)).containsExactly("1", "2");
        assertThat(admin.queryForObject("""
                SELECT (old_value->'definition'->>'priority') || '>' || (new_value->'definition'->>'priority') FROM audit_log
                WHERE entity_id = ? AND action = 'promotion.rule.updated'""", String.class, id)).isEqualTo("10>20");
    }

    @Test
    void aRemovedRuleLeavesTheListAndReachesTheRegistersAsATombstone() throws Exception {
        UUID id = Uuid7.next();
        create(tenant, "owner", id, tenPercent());

        int first = mvc.perform(delete("/promotions/rules/" + id).with(token(tenant, "owner"))).andReturn().getResponse().getStatus();
        int again = mvc.perform(delete("/promotions/rules/" + id).with(token(tenant, "owner"))).andReturn().getResponse().getStatus();

        assertThat(first).isEqualTo(204);
        assertThat(again).isEqualTo(204);
        assertThat(list(tenant)).isEqualTo("[]");
        assertThat(update(tenant, "owner", id, 2, tenPercent()).getResponse().getStatus()).isEqualTo(404);
        assertThat(admin.queryForList("SELECT deleted::text FROM sync_change WHERE entity_id = ? ORDER BY seq", String.class, id))
                .containsExactly("false", "true");
        assertThat(actions(id)).containsExactly("promotion.rule.created", "promotion.rule.removed");
        assertThat(feedPageIsValid(tenant)).isTrue();
    }

    @Test
    void aBusinessNeverSeesOrTouchesTheRulesOfAnother() throws Exception {
        UUID id = Uuid7.next();
        create(tenant, "owner", id, tenPercent());

        assertThat(list(otherTenant)).isEqualTo("[]");
        assertThat(update(otherTenant, "owner", id, 1, tenPercent().put("priority", 5)).getResponse().getStatus()).isEqualTo(404);
        assertThat(mvc.perform(delete("/promotions/rules/" + id).with(token(otherTenant, "owner"))).andReturn().getResponse()
                .getStatus()).isEqualTo(404);
        assertThat(create(otherTenant, "owner", id, tenPercent()).getResponse().getStatus()).isEqualTo(409);
        assertThat(rows(otherTenant)).isZero();
        assertThat(JSON.readTree(list(tenant)).get(0).get("revision").longValue()).isEqualTo(1);
    }

    @Test
    void theTableForcesRowLevelSecurity() {
        assertThat(admin.queryForObject("""
                SELECT relrowsecurity AND relforcerowsecurity FROM pg_class WHERE relname = 'promotion_rule'""",
                Boolean.class)).isTrue();
    }

    // --- helpers ----------------------------------------------------------------------------------------------

    private static ObjectNode tenPercent() {
        ObjectNode definition = JSON.createObjectNode();
        definition.put("schemaVersion", 1).put("name", "10% en martillos").put("active", true).put("priority", 10)
                .put("stackable", false).putNull("validFrom").putNull("validUntil");
        definition.putObject("target").put("kind", "products").putArray("productIds").add(HAMMER);
        definition.putObject("condition").put("minQuantityMilli", 0);
        definition.putObject("action").put("type", "percent_off").put("percentBp", 1000);
        return definition;
    }

    private MvcResult create(UUID business, String role, UUID id, JsonNode definition) throws Exception {
        ObjectNode body = JSON.createObjectNode().put("id", id.toString());
        body.set("definition", definition);
        return mvc.perform(post("/promotions/rules").with(token(business, role)).contentType(MediaType.APPLICATION_JSON)
                .content(body.toString())).andReturn();
    }

    private MvcResult update(UUID business, String role, UUID id, long revision, JsonNode definition) throws Exception {
        ObjectNode body = JSON.createObjectNode().put("revision", revision);
        body.set("definition", definition);
        return mvc.perform(put("/promotions/rules/" + id).with(token(business, role)).contentType(MediaType.APPLICATION_JSON)
                .content(body.toString())).andReturn();
    }

    private String list(UUID business) throws Exception {
        MvcResult result = mvc.perform(get("/promotions/rules").with(token(business, "owner"))).andReturn();
        assertThat(result.getResponse().getStatus()).isEqualTo(200);
        return result.getResponse().getContentAsString();
    }

    private List<String> actions(UUID id) {
        return admin.queryForList("SELECT action FROM audit_log WHERE entity_id = ? ORDER BY created_at, id", String.class, id);
    }

    private List<String> publishedRevisions(UUID id) {
        return admin.queryForList("""
                SELECT payload->>'revision' FROM sync_change WHERE entity_id = ? AND entity_type = 'promotion_rule' ORDER BY seq""",
                String.class, id);
    }

    /** Builds the page a register would pull from the feed of the business and checks it against the shared schema. */
    private boolean feedPageIsValid(UUID business) {
        List<Map<String, Object>> rows = admin.queryForList("""
                SELECT seq, entity_type, entity_id, deleted, schema_version, payload::text AS payload, changed_at
                FROM sync_change WHERE tenant_id = ? ORDER BY seq""", business);
        ObjectNode page = JSON.createObjectNode();
        var changes = page.putArray("changes");
        for (Map<String, Object> row : rows) {
            ObjectNode change = changes.addObject().put("seq", ((Number) row.get("seq")).longValue())
                    .put("entityType", (String) row.get("entity_type")).put("entityId", row.get("entity_id").toString())
                    .put("deleted", (Boolean) row.get("deleted")).put("schemaVersion", ((Number) row.get("schema_version")).intValue())
                    .put("changedAt", ((java.sql.Timestamp) row.get("changed_at")).toInstant().toString());
            if (row.get("payload") != null) {
                change.set("payload", JSON.readTree((String) row.get("payload")));
            }
        }
        page.put("nextCursor", String.valueOf(rows.isEmpty() ? 0 : ((Number) rows.getLast().get("seq")).longValue()));
        page.put("hasMore", false);
        return PULL_SCHEMA.validate(page).isEmpty();
    }

    private long rows(UUID business) {
        Long count = admin.queryForObject("SELECT count(*) FROM promotion_rule WHERE tenant_id = ?", Long.class, business);
        return count == null ? 0 : count;
    }

    private JwtRequestPostProcessor token(UUID business, String role) {
        String subject = role + "-" + business;
        admin.update("INSERT INTO app_user (id, tenant_id, display_name, role, idp_subject) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING",
                Uuid7.next(), business, role, role, subject);
        // aal2: the session passed the second factor, which Supabase Auth requires of an owner (ADR 0118).
        return jwt().jwt(token -> token.subject(subject).claim("tenant_id", business.toString()).claim("aal", "aal2"));
    }
}
