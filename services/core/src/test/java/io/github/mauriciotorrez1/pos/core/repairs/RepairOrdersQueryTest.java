package io.github.mauriciotorrez1.pos.core.repairs;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.jwt;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;

import io.github.mauriciotorrez1.pos.core.CoreApplication;
import io.github.mauriciotorrez1.pos.db.PostgresTestConfiguration;
import io.github.mauriciotorrez1.pos.id.Uuid7;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.context.annotation.Import;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.JwtRequestPostProcessor;
import org.springframework.test.web.servlet.MockMvc;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/**
 * The repair orders as the panel reads them (ADR 0167): newest first with their current state, found by folio, name or
 * phone, never from another business, only by the owner and the manager, and without the name or the phone of a customer
 * who asked to erase their data.
 */
@SpringBootTest(classes = CoreApplication.class, properties = "core.repairs.photos.storage=memory")
@AutoConfigureMockMvc
@Import(PostgresTestConfiguration.class)
class RepairOrdersQueryTest {

    private static final JsonMapper JSON = JsonMapper.builder().build();
    private static final UUID STAFF = UUID.fromString("0193a5c0-0000-7000-8000-000000000042");

    @Autowired
    private MockMvc mvc;

    @Autowired
    @Qualifier("adminJdbc")
    private JdbcTemplate admin;

    private final UUID tenant = Uuid7.next();
    private final UUID register = Uuid7.next();
    private UUID older;
    private UUID newer;

    @BeforeEach
    void seed() {
        admin.update("INSERT INTO tenant (id, name) VALUES (?, 'Test business')", tenant);
        older = seedOrder(tenant, "TLAP-RC1-00001", "Ana López", "5512345678", Instant.parse("2026-12-20T16:00:00Z"));
        newer = seedOrder(tenant, "TLAP-RC1-00002", "Beto Ruiz", "5587654321", Instant.parse("2026-12-21T16:00:00Z"));
        admin.update("""
                INSERT INTO repair_status_change (tenant_id, id, op_id, register_id, order_id, step, from_status, to_status, estimate_cents,
                    changed_by, changed_at)
                VALUES (?, ?, ?, ?, ?, 1, 'received', 'quoted', 45000, ?, '2026-12-21T18:00:00Z')
                """, tenant, Uuid7.next(), Uuid7.next(), register, newer, STAFF);
    }

    @Test
    void theOrdersAreListedNewestFirstWithTheirState() throws Exception {
        JsonNode page = read("/repairs", "owner");

        assertThat(page.path("total").asLong()).isEqualTo(2);
        assertThat(page.path("items").get(0).path("id").asString()).isEqualTo(newer.toString());
        assertThat(page.path("items").get(0).path("status").asString()).isEqualTo("quoted");
        assertThat(page.path("items").get(1).path("status").asString()).isEqualTo("received");
    }

    @Test
    void anOrderIsFoundByFolioNameOrPhone() throws Exception {
        assertThat(read("/repairs?q=00001", "manager").path("items")).hasSize(1);
        assertThat(read("/repairs?q=beto", "manager").path("items").get(0).path("id").asString()).isEqualTo(newer.toString());
        assertThat(read("/repairs?q=87654", "manager").path("items")).hasSize(1);
        assertThat(read("/repairs?q=100%25", "manager").path("items")).isEmpty();
    }

    @Test
    void theDetailCarriesTheLastEstimate() throws Exception {
        JsonNode order = read("/repairs/" + newer, "owner");

        assertThat(order.path("folio").asString()).isEqualTo("TLAP-RC1-00002");
        assertThat(order.path("customerPhone").asString()).isEqualTo("5587654321");
        assertThat(order.path("estimateCents").asLong()).isEqualTo(45000);
        assertThat(order.path("customerErased").asBoolean()).isFalse();
    }

    @Test
    void anErasedCustomerIsNeitherShownNorFound() throws Exception {
        admin.update("INSERT INTO repair_photo_erasure (tenant_id, order_id, customer_id, event_id, erased_by, photo_count) VALUES (?, ?, ?, ?, ?, 0)",
                tenant, older, Uuid7.next(), Uuid7.next(), STAFF);

        JsonNode order = read("/repairs/" + older, "owner");
        assertThat(order.path("customerName").asString()).isEqualTo(RepairOrderQueries.ERASED_CUSTOMER);
        assertThat(order.path("customerPhone").isNull()).isTrue();
        assertThat(order.path("customerErased").asBoolean()).isTrue();
        assertThat(read("/repairs?q=ana", "owner").path("items")).isEmpty();
        assertThat(read("/repairs?q=5512345678", "owner").path("items")).isEmpty();
        assertThat(read("/repairs?q=00001", "owner").path("items")).hasSize(1);
    }

    @Test
    void anotherBusinessAndACashierReadNothing() throws Exception {
        UUID other = Uuid7.next();
        admin.update("INSERT INTO tenant (id, name) VALUES (?, 'Other business')", other);

        assertThat(response("/repairs/" + newer, token(other, "owner")).getStatus()).isEqualTo(404);
        assertThat(JSON.readTree(response("/repairs", token(other, "owner")).getContentAsString()).path("total").asLong()).isZero();
        assertThat(response("/repairs", token(tenant, "cashier")).getStatus()).isEqualTo(403);
        assertThat(mvc.perform(get("/repairs")).andReturn().getResponse().getStatus()).isEqualTo(401);
        assertThat(response("/repairs?size=500", token(tenant, "owner")).getStatus()).isEqualTo(400);
    }

    private JsonNode read(String path, String role) throws Exception {
        MockHttpServletResponse answer = response(path, token(tenant, role));
        assertThat(answer.getStatus()).as(answer.getContentAsString()).isEqualTo(200);
        return JSON.readTree(answer.getContentAsString());
    }

    private MockHttpServletResponse response(String path, JwtRequestPostProcessor token) throws Exception {
        return mvc.perform(get(path).with(token)).andReturn().getResponse();
    }

    private UUID seedOrder(UUID business, String folio, String name, String phone, Instant receivedAt) {
        UUID id = Uuid7.next();
        admin.update("""
                INSERT INTO repair_order (tenant_id, id, op_id, register_id, folio, customer_name, customer_phone, device, reported_fault,
                    deposit_cents, received_by, received_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, 'Taladro', 'No enciende', 0, ?, ?)
                """, business, id, Uuid7.next(), register, folio, name, phone, STAFF, Timestamp.from(receivedAt));
        return id;
    }

    private JwtRequestPostProcessor token(UUID business, String role) {
        String subject = role + "-" + business;
        admin.update("INSERT INTO app_user (id, tenant_id, display_name, role, idp_subject) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING",
                Uuid7.next(), business, role, role, subject);
        return jwt().jwt(token -> token.subject(subject).claim("tenant_id", business.toString()).claim("aal", "aal2"));
    }
}
