package io.github.mauriciotorrez1.pos.core.sync;

import static io.github.mauriciotorrez1.pos.core.sync.SyncFixtures.JSON;
import static io.github.mauriciotorrez1.pos.core.sync.SyncFixtures.batch;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.jwt;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import io.github.mauriciotorrez1.pos.core.CoreApplication;
import io.github.mauriciotorrez1.pos.core.identity.DeviceToken;
import io.github.mauriciotorrez1.pos.db.PostgresTestConfiguration;
import io.github.mauriciotorrez1.pos.id.Uuid7;
import io.github.mauriciotorrez1.pos.security.DeviceFixtures;
import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.List;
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
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.node.ArrayNode;
import tools.jackson.databind.node.ObjectNode;

/**
 * Transfers between branches over the real HTTP layer and PostgreSQL with row-level security (F4-05, F4-06, ADR 0151):
 * the source register sends, the destination register receives, both see the transfer in their branch feed, the stock
 * of each branch moves only when it should, and lots and serials travel with the goods. The tenant feed of the old
 * registers never sees any of it.
 */
@SpringBootTest(classes = CoreApplication.class)
@AutoConfigureMockMvc
@Import(PostgresTestConfiguration.class)
class BranchTransfersSyncTest {

    private static final SecureRandom RANDOM = new SecureRandom();

    @Autowired
    private MockMvc mvc;

    @Autowired
    @Qualifier("adminJdbc")
    private JdbcTemplate admin;

    private final UUID tenant = Uuid7.next();
    private final UUID mainRegister = Uuid7.next();
    private final UUID northRegister = Uuid7.next();
    private final UUID owner = Uuid7.next();
    private final UUID north = Uuid7.next();
    private UUID main;
    private String mainCredential;
    private String northCredential;

    @BeforeEach
    void seed() {
        admin.update("INSERT INTO tenant (id, name) VALUES (?, 'Test business')", tenant);
        mainCredential = DeviceFixtures.enroll(admin, tenant, mainRegister);
        main = admin.queryForObject("SELECT branch_id FROM register WHERE id = ?", UUID.class, mainRegister);
        admin.update("INSERT INTO branch (id, tenant_id, code, name) VALUES (?, ?, 'NORTE', 'Sucursal norte')", north, tenant);
        northCredential = enroll(northRegister, north);
    }

    @Test
    void aTransferLeavesTheSourceAndEntersTheDestinationWhenReceived() throws Exception {
        UUID cement = Uuid7.next();
        UUID transferId = Uuid7.next();
        UUID lineId = Uuid7.next();

        assertThat(push(mainRegister, mainCredential, sent(transferId, main, north, line(lineId, cement, 10_000)))).isEqualTo("accepted");

        assertThat(transferStatus(transferId)).isEqualTo("sent");
        JsonNode sentStock = stockOf(cement);
        assertThat(sentStock.get("byBranchMilli").get(main.toString()).asLong()).isEqualTo(-10_000L);
        assertThat(sentStock.get("inTransitMilli").asLong()).isEqualTo(10_000L);
        assertThat(sentStock.get("totalMilli").asLong()).as("goods on the road still belong to the business").isZero();

        assertThat(push(northRegister, northCredential, received(transferId, lineId, 10_000))).isEqualTo("accepted");

        assertThat(transferStatus(transferId)).isEqualTo("received");
        JsonNode receivedStock = stockOf(cement);
        assertThat(receivedStock.get("byBranchMilli").get(north.toString()).asLong()).isEqualTo(10_000L);
        assertThat(receivedStock.get("inTransitMilli").asLong()).isZero();
        assertThat(count("SELECT count(*) FROM audit_log WHERE tenant_id = ? AND action IN ('stock_transfer.sent', 'stock_transfer.received')"))
                .isEqualTo(2);
    }

    @Test
    void lessThanWasSentIsReceivedWithDifferencesAndASecondReceiptIsOnlyAudited() throws Exception {
        UUID transferId = Uuid7.next();
        UUID lineId = Uuid7.next();
        assertThat(push(mainRegister, mainCredential, sent(transferId, main, north, line(lineId, Uuid7.next(), 5_000)))).isEqualTo("accepted");

        assertThat(push(northRegister, northCredential, received(transferId, lineId, 4_000))).isEqualTo("accepted");
        assertThat(push(northRegister, northCredential, received(transferId, lineId, 5_000))).as("a second register received it too")
                .isEqualTo("accepted");

        assertThat(transferStatus(transferId)).isEqualTo("received_with_differences");
        assertThat(admin.queryForObject("SELECT received_milli FROM stock_transfer_receipt_line WHERE line_id = ?", Long.class, lineId))
                .isEqualTo(4_000L);
        assertThat(count("SELECT count(*) FROM audit_log WHERE tenant_id = ? AND action = 'stock_transfer.duplicate_receipt'")).isEqualTo(1);
    }

    @Test
    void aTransferThatDoesNotFitItsRegistersGoesToQuarantine() throws Exception {
        UUID product = Uuid7.next();
        assertThat(push(mainRegister, mainCredential, sent(Uuid7.next(), north, main, line(Uuid7.next(), product, 1_000))))
                .as("sent from a branch other than the register's").isEqualTo("quarantined");
        assertThat(push(mainRegister, mainCredential, sent(Uuid7.next(), main, main, line(Uuid7.next(), product, 1_000))))
                .as("to the same branch").isEqualTo("quarantined");
        assertThat(push(mainRegister, mainCredential, sent(Uuid7.next(), main, Uuid7.next(), line(Uuid7.next(), product, 1_000))))
                .as("to a branch the business does not have").isEqualTo("quarantined");
        assertThat(push(northRegister, northCredential, received(Uuid7.next(), Uuid7.next(), 1_000)))
                .as("a transfer the core does not have").isEqualTo("quarantined");

        UUID transferId = Uuid7.next();
        UUID lineId = Uuid7.next();
        assertThat(push(mainRegister, mainCredential, sent(transferId, main, north, line(lineId, product, 1_000)))).isEqualTo("accepted");
        assertThat(push(mainRegister, mainCredential, received(transferId, lineId, 1_000)))
                .as("received by the source").isEqualTo("quarantined");
        assertThat(transferStatus(transferId)).isEqualTo("sent");
    }

    @Test
    void theBranchFeedCarriesTheTransferToBothBranchesAndTheTenantFeedNeverDoes() throws Exception {
        UUID transferId = Uuid7.next();
        UUID lineId = Uuid7.next();
        assertThat(push(mainRegister, mainCredential, sent(transferId, main, north, line(lineId, Uuid7.next(), 2_000)))).isEqualTo("accepted");
        assertThat(push(northRegister, northCredential, received(transferId, lineId, 2_000))).isEqualTo("accepted");

        JsonNode northPull = branchPull(northCredential, "");
        assertThat(northPull.get("branch").get("id").asString()).isEqualTo(north.toString());
        assertThat(northPull.get("branches")).hasSize(2);
        List<JsonNode> northTransfers = changes(northPull, "stock_transfer");
        assertThat(northTransfers).hasSize(2);
        assertThat(northTransfers.get(1).get("payload").get("status").asString()).isEqualTo("received");
        assertThat(changes(branchPull(mainCredential, ""), "stock_transfer")).hasSize(2);

        JsonNode tenantPull = JSON.readTree(mvc.perform(get("/sync/pull").with(DeviceFixtures.device(northCredential)))
                .andExpect(status().isOk()).andReturn().getResponse().getContentAsString());
        for (JsonNode change : tenantPull.get("changes")) {
            assertThat(change.get("entityType").asString()).isNotEqualTo("stock_transfer");
        }

        String cursor = northPull.get("nextCursor").asString();
        assertThat(branchPull(northCredential, "?cursor=" + cursor).get("changes")).as("nothing new after the cursor").isEmpty();
    }

    @Test
    void anotherBranchNeverSeesATransferThatIsNotItsOwn() throws Exception {
        UUID south = Uuid7.next();
        UUID southRegister = Uuid7.next();
        admin.update("INSERT INTO branch (id, tenant_id, code, name) VALUES (?, ?, 'SUR', 'Sucursal sur')", south, tenant);
        String southCredential = enroll(southRegister, south);

        assertThat(push(mainRegister, mainCredential, sent(Uuid7.next(), main, north, line(Uuid7.next(), Uuid7.next(), 1_000))))
                .isEqualTo("accepted");

        assertThat(changes(branchPull(southCredential, ""), "stock_transfer")).isEmpty();
    }

    @Test
    void lotsAndSerialsTravelWithTheTransferAndReachTheBranchFeed() throws Exception {
        UUID paint = Uuid7.next();
        UUID drill = Uuid7.next();
        UUID lotId = Uuid7.next();
        ObjectNode registration = registered(paint);
        registration.putArray("lots").addObject().put("lotId", lotId.toString()).put("code", "L-12").put("expiresOn", "2027-01-10")
                .put("quantityMilli", 4_000);
        assertThat(push(mainRegister, mainCredential, SyncFixtures.operation(Uuid7.next(), "controlled_stock.registered", registration)))
                .isEqualTo("accepted");
        ObjectNode serials = registered(drill);
        serials.putArray("serials").add("TP-0001");
        assertThat(push(mainRegister, mainCredential, SyncFixtures.operation(Uuid7.next(), "controlled_stock.registered", serials)))
                .isEqualTo("accepted");

        UUID transferId = Uuid7.next();
        UUID paintLine = Uuid7.next();
        UUID drillLine = Uuid7.next();
        ObjectNode lotLine = line(paintLine, paint, 3_000);
        lotLine.putArray("lots").addObject().put("lotId", lotId.toString()).put("code", "L-12").put("expiresOn", "2027-01-10")
                .put("quantityMilli", 3_000);
        ObjectNode serialLine = line(drillLine, drill, 1_000);
        serialLine.putArray("serials").add("TP-0001");
        assertThat(push(mainRegister, mainCredential, sent(transferId, main, north, lotLine, serialLine))).isEqualTo("accepted");

        ObjectNode receipt = received(transferId, paintLine, 3_000);
        ObjectNode paintBack = (ObjectNode) receipt.get("payload").get("lines").get(0);
        paintBack.putArray("lots").addObject().put("lotId", lotId.toString()).put("code", "L-12").put("expiresOn", "2027-01-10")
                .put("quantityMilli", 3_000);
        ObjectNode drillBack = ((ArrayNode) receipt.get("payload").get("lines")).addObject();
        drillBack.put("lineId", drillLine.toString());
        drillBack.put("receivedMilli", 1_000);
        drillBack.putArray("serials").add("TP-0001");
        assertThat(push(northRegister, northCredential, receipt)).isEqualTo("accepted");

        assertThat(admin.queryForList("SELECT kind FROM stock_lot_movement WHERE tenant_id = ? ORDER BY occurred_at, kind", String.class, tenant))
                .containsExactlyInAnyOrder("registration", "transfer_out", "transfer_in");
        assertThat(admin.queryForList("""
                SELECT m.kind FROM serial_movement m JOIN product_serial s ON s.tenant_id = m.tenant_id AND s.id = m.serial_id
                WHERE m.tenant_id = ? AND s.serial_number = 'TP-0001'
                """, String.class, tenant)).containsExactlyInAnyOrder("registration", "transfer_out", "transfer_in");

        JsonNode northPull = branchPull(northCredential, "");
        assertThat(changes(northPull, "lot_movement")).extracting(change -> change.get("payload").get("kind").asString())
                .contains("transfer_in");
        assertThat(changes(northPull, "serial_movement")).extracting(change -> change.get("payload").get("serialNumber").asString())
                .contains("TP-0001");
        JsonNode transfer = changes(northPull, "stock_transfer").get(0).get("payload");
        assertThat(transfer.get("lines").findValues("lots")).isNotEmpty();
        assertThat(transfer.get("lines").findValues("serials")).isNotEmpty();
    }

    @Test
    void theTransferTablesAreAppendOnly() throws Exception {
        UUID transferId = Uuid7.next();
        assertThat(push(mainRegister, mainCredential, sent(transferId, main, north, line(Uuid7.next(), Uuid7.next(), 1_000)))).isEqualTo("accepted");

        assertThatThrownBy(() -> admin.update("UPDATE stock_transfer SET note = 'x' WHERE id = ?", transferId)).hasMessageContaining("append-only");
        assertThatThrownBy(() -> admin.update("DELETE FROM stock_transfer_line WHERE transfer_id = ?", transferId))
                .hasMessageContaining("append-only");
    }

    @Test
    void aRegisterNeverChangesBranch() {
        assertThatThrownBy(() -> admin.update("UPDATE register SET branch_id = ? WHERE id = ?", north, mainRegister))
                .hasMessageContaining("branch");
    }

    private String enroll(UUID registerId, UUID branchId) {
        String code = "R" + registerId.toString().replace("-", "").substring(12, 20).toUpperCase();
        admin.update("INSERT INTO register (id, tenant_id, branch_id, code, name) VALUES (?, ?, ?, ?, 'Counter')", registerId, tenant, branchId, code);
        String token = DeviceToken.generate(tenant, RANDOM);
        admin.update("INSERT INTO register_device (register_id, tenant_id, token_hash) VALUES (?, ?, ?)", registerId, tenant, DeviceToken.hash(token));
        return token;
    }

    private ObjectNode sent(UUID transferId, UUID source, UUID destination, ObjectNode... lines) {
        ObjectNode payload = JSON.createObjectNode();
        payload.put("transferId", transferId.toString());
        payload.put("sourceBranchId", source.toString());
        payload.put("destinationBranchId", destination.toString());
        payload.put("sentBy", owner.toString());
        payload.put("authorizedBy", owner.toString());
        payload.put("note", "Para la obra del lunes");
        ArrayNode array = payload.putArray("lines");
        for (ObjectNode line : lines) {
            array.add(line);
        }
        return SyncFixtures.operation(Uuid7.next(), "stock.transfer_sent", payload);
    }

    private static ObjectNode line(UUID lineId, UUID productId, long quantityMilli) {
        ObjectNode line = JSON.createObjectNode();
        line.put("lineId", lineId.toString());
        line.put("productId", productId.toString());
        line.put("quantityMilli", quantityMilli);
        return line;
    }

    private ObjectNode received(UUID transferId, UUID lineId, long receivedMilli) {
        ObjectNode payload = JSON.createObjectNode();
        payload.put("transferId", transferId.toString());
        payload.put("receivedBy", owner.toString());
        payload.putNull("note");
        payload.putArray("lines").addObject().put("lineId", lineId.toString()).put("receivedMilli", receivedMilli);
        return SyncFixtures.operation(Uuid7.next(), "stock.transfer_received", payload);
    }

    private ObjectNode registered(UUID productId) {
        ObjectNode payload = JSON.createObjectNode();
        payload.put("entryId", Uuid7.next().toString());
        payload.put("productId", productId.toString());
        payload.put("registeredBy", owner.toString());
        payload.put("authorizedBy", owner.toString());
        return payload;
    }

    private String transferStatus(UUID transferId) throws Exception {
        return ownerGet("/transfers/" + transferId).get("status").asString();
    }

    private JsonNode stockOf(UUID productId) throws Exception {
        for (JsonNode product : ownerGet("/branches/stock")) {
            if (product.get("productId").asString().equals(productId.toString())) {
                return product;
            }
        }
        throw new AssertionError("No stock for " + productId);
    }

    private JsonNode ownerGet(String path) throws Exception {
        return JSON.readTree(mvc.perform(get(path).with(ownerToken())).andExpect(status().isOk()).andReturn().getResponse().getContentAsString());
    }

    private JwtRequestPostProcessor ownerToken() {
        String subject = "owner-" + tenant;
        admin.update("INSERT INTO app_user (id, tenant_id, display_name, role, idp_subject) VALUES (?, ?, 'Dueño', 'owner', ?) ON CONFLICT DO NOTHING",
                Uuid7.next(), tenant, subject);
        return jwt().jwt(token -> token.subject(subject).claim("tenant_id", tenant.toString()).claim("aal", "aal2"));
    }

    private JsonNode branchPull(String credential, String query) throws Exception {
        return JSON.readTree(mvc.perform(get("/sync/branch-pull" + query).with(DeviceFixtures.device(credential)))
                .andExpect(status().isOk()).andReturn().getResponse().getContentAsString());
    }

    private static List<JsonNode> changes(JsonNode page, String entityType) {
        List<JsonNode> found = new ArrayList<>();
        for (JsonNode change : page.get("changes")) {
            if (entityType.equals(change.get("entityType").asString())) {
                found.add(change);
            }
        }
        return found;
    }

    private int count(String sql) {
        Integer value = admin.queryForObject(sql, Integer.class, tenant);
        return value == null ? 0 : value;
    }

    private String push(UUID registerId, String credential, ObjectNode operation) throws Exception {
        String body = mvc.perform(post("/sync/push").with(DeviceFixtures.device(credential))
                        .contentType(MediaType.APPLICATION_JSON).content(batch(registerId, operation).toString()))
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString();
        return JSON.readTree(body).get("results").get(0).get("status").asString();
    }
}
