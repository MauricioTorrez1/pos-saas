package io.github.mauriciotorrez1.pos.core.sync;

import static io.github.mauriciotorrez1.pos.core.sync.SyncFixtures.JSON;
import static io.github.mauriciotorrez1.pos.core.sync.SyncFixtures.batch;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import io.github.mauriciotorrez1.pos.core.CoreApplication;
import io.github.mauriciotorrez1.pos.db.PostgresTestConfiguration;
import io.github.mauriciotorrez1.pos.id.Uuid7;
import io.github.mauriciotorrez1.pos.security.DeviceFixtures;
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
import org.springframework.test.web.servlet.MockMvc;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.node.ArrayNode;
import tools.jackson.databind.node.ObjectNode;

/**
 * Controlled products reach the core (F4-16, F4-17, F4-20, ADR 0147), on real PostgreSQL with row-level security: the
 * controls of a product go to the change feed, the lots and serials of sales, returns, receipts, registrations and
 * write-offs fill their own ledgers, and the age check is kept with the sale. A lot or a serial that does not fit never
 * sends a sale to quarantine: it is audited for the owner.
 */
@SpringBootTest(classes = CoreApplication.class)
@AutoConfigureMockMvc
@Import(PostgresTestConfiguration.class)
class ControlledProductsSyncTest {

    private static final String OCCURRED_AT = "2026-12-01T16:00:00.000Z";

    @Autowired
    private MockMvc mvc;

    @Autowired
    @Qualifier("adminJdbc")
    private JdbcTemplate admin;

    private final UUID tenant = Uuid7.next();
    private final UUID register = Uuid7.next();
    private final UUID owner = Uuid7.next();
    private String credential;

    @BeforeEach
    void seed() {
        admin.update("INSERT INTO tenant (id, name) VALUES (?, 'Test business')", tenant);
        credential = DeviceFixtures.enroll(admin, tenant, register);
    }

    @Test
    void theControlsOfAProductAreKeptOnceAndGoDownTheChangeFeed() throws Exception {
        UUID paint = createProduct("Pintura vinílica 1 L", "piece");
        UUID changeId = Uuid7.next();

        assertThat(push(controlsSet(changeId, paint, "lot", true))).isEqualTo("accepted");

        assertThat(admin.queryForMap("SELECT stock_tracking, age_restricted FROM product WHERE tenant_id = ? AND id = ?", tenant, paint))
                .containsEntry("stock_tracking", "lot").containsEntry("age_restricted", true);
        JsonNode published = JSON.readTree(admin.queryForObject("""
                SELECT payload::text FROM sync_change WHERE tenant_id = ? AND entity_id = ? ORDER BY seq DESC LIMIT 1
                """, String.class, tenant, paint));
        assertThat(published.get("tracking").asString()).isEqualTo("lot");
        assertThat(published.get("ageRestricted").asBoolean()).isTrue();
        assertThat(push(controlsSet(changeId, paint, "none", false))).as("the same change twice").isEqualTo("quarantined");
        assertThat(count("SELECT count(*) FROM audit_log WHERE tenant_id = ? AND action = 'product.controls_set'")).isEqualTo(1);
    }

    @Test
    void aProductSoldByTheMeterOrUnknownCannotBeFollowedBySerial() throws Exception {
        UUID cable = createProduct("Cable THW", "meter");

        assertThat(push(controlsSet(Uuid7.next(), cable, "serial", false))).isEqualTo("quarantined");
        assertThat(push(controlsSet(Uuid7.next(), Uuid7.next(), "lot", false))).isEqualTo("quarantined");
        assertThat(admin.queryForObject("SELECT stock_tracking FROM product WHERE tenant_id = ? AND id = ?", String.class, tenant, cable))
                .isEqualTo("none");
    }

    @Test
    void aSaleWritesWhatItTookFromEachLotItsSerialsAndItsAgeCheck() throws Exception {
        UUID paint = Uuid7.next();
        UUID drill = Uuid7.next();
        UUID sooner = Uuid7.next();
        UUID cashier = Uuid7.next();
        UUID saleId = Uuid7.next();
        ObjectNode sale = sale(saleId, cashier);
        ObjectNode paintLine = line(sale, paint, "Pintura vinílica 1 L", 2000, 10_000);
        lots(paintLine).add(lot(sooner, "PRONTO", "2027-01-10", 1500));
        lots(paintLine).add(lot(Uuid7.next(), "TARDE", "2027-09-01", 500));
        line(sale, drill, "Taladro", 1000, 5_000).putArray("serials").add("TP-0001");
        sale.putObject("ageCheck").put("confirmedBy", cashier.toString()).put("confirmedAt", OCCURRED_AT);

        assertThat(push(saleOperation(sale))).isEqualTo("accepted");

        assertThat(admin.queryForList("""
                SELECT l.code, l.expires_on::text AS expires_on, m.kind, m.quantity_milli FROM stock_lot_movement m
                JOIN stock_lot l ON l.tenant_id = m.tenant_id AND l.id = m.lot_id WHERE m.tenant_id = ? ORDER BY l.code
                """, tenant)).containsExactly(
                Map.of("code", "PRONTO", "expires_on", "2027-01-10", "kind", "sale", "quantity_milli", -1500L),
                Map.of("code", "TARDE", "expires_on", "2027-09-01", "kind", "sale", "quantity_milli", -500L));
        assertThat(admin.queryForObject("SELECT id FROM stock_lot WHERE tenant_id = ? AND code = 'PRONTO'", UUID.class, tenant))
                .as("the lot keeps the id the register gave it").isEqualTo(sooner);
        assertThat(serialMovements("TP-0001")).containsExactly("sale");
        assertThat(admin.queryForObject("SELECT confirmed_by FROM sale_age_check WHERE tenant_id = ? AND sale_id = ?", UUID.class, tenant, saleId))
                .isEqualTo(cashier);
    }

    @Test
    void twoRegistersThatNameTheSameLotCodeReachTheSameLot() throws Exception {
        UUID paint = Uuid7.next();
        for (int sale = 0; sale < 2; sale++) {
            ObjectNode payload = sale(Uuid7.next(), null);
            lots(line(payload, paint, "Pintura vinílica 1 L", 1000, 10_000)).add(lot(Uuid7.next(), "L-12", "2027-01-10", 1000));
            assertThat(push(saleOperation(payload))).isEqualTo("accepted");
        }

        assertThat(count("SELECT count(*) FROM stock_lot WHERE tenant_id = ?")).isEqualTo(1);
        assertThat(admin.queryForObject("SELECT sum(quantity_milli) FROM stock_lot_movement WHERE tenant_id = ?", Long.class, tenant))
                .isEqualTo(-2000L);
    }

    @Test
    void aReturnPutsBackItsLotsAndSerials() throws Exception {
        UUID drill = Uuid7.next();
        UUID paint = Uuid7.next();
        UUID saleId = Uuid7.next();
        UUID lotId = Uuid7.next();
        ObjectNode sale = sale(saleId, null);
        ObjectNode drillLine = line(sale, drill, "Taladro", 1000, 5_000);
        drillLine.putArray("serials").add("TP-0001");
        ObjectNode paintLine = line(sale, paint, "Pintura vinílica 1 L", 1000, 10_000);
        lots(paintLine).add(lot(lotId, "L-12", null, 1000));
        assertThat(push(saleOperation(sale))).isEqualTo("accepted");

        ObjectNode back = (ObjectNode) SyncFixtures.saleReturn(Uuid7.next(), saleId, UUID.fromString(drillLine.get("id").asString()), 1000, 5_000);
        ObjectNode returned = (ObjectNode) back.get("payload").get("lines").get(0);
        returned.putArray("serials").add("TP-0001");
        ObjectNode paintBack = ((ArrayNode) back.get("payload").get("lines")).addObject();
        paintBack.put("id", Uuid7.next().toString());
        paintBack.put("saleLineId", paintLine.get("id").asString());
        paintBack.put("quantityMilli", 1000);
        paintBack.put("refundCents", 10_000);
        lots(paintBack).add(lot(lotId, "L-12", null, 1000));
        ((ObjectNode) back.get("payload")).put("totalCents", 15_000);
        ((ObjectNode) back.get("payload").get("refunds").get(0)).put("amountCents", 15_000);

        assertThat(push(back)).isEqualTo("accepted");

        assertThat(serialMovements("TP-0001")).containsExactly("sale", "return");
        assertThat(admin.queryForObject("SELECT sum(quantity_milli) FROM stock_lot_movement WHERE tenant_id = ?", Long.class, tenant))
                .isZero();
    }

    @Test
    void registeredStockFillsTheLedgersAndASerialReceivedTwiceIsAuditedNotDuplicated() throws Exception {
        UUID drill = Uuid7.next();
        UUID paint = Uuid7.next();
        ObjectNode serials = registered(drill);
        serials.putArray("serials").add("TP-0001").add("TP-0002");
        ObjectNode lots = registered(paint);
        lots(lots).add(lot(Uuid7.next(), "L-12", "2027-01-10", 4000));

        assertThat(push(SyncFixtures.operation(Uuid7.next(), "controlled_stock.registered", serials))).isEqualTo("accepted");
        assertThat(push(SyncFixtures.operation(Uuid7.next(), "controlled_stock.registered", lots))).isEqualTo("accepted");
        assertThat(push(SyncFixtures.operation(Uuid7.next(), "controlled_stock.registered", serials))).as("the same entry twice")
                .isEqualTo("quarantined");

        ObjectNode again = registered(drill);
        again.putArray("serials").add("TP-0002").add("TP-0003");
        assertThat(push(SyncFixtures.operation(Uuid7.next(), "controlled_stock.registered", again))).isEqualTo("accepted");

        assertThat(serialMovements("TP-0002")).containsExactly("registration");
        assertThat(serialMovements("TP-0003")).containsExactly("registration");
        assertThat(count("SELECT count(*) FROM audit_log WHERE tenant_id = ? AND action = 'serial.duplicate'")).isEqualTo(1);
        assertThat(admin.queryForObject("SELECT sum(quantity_milli) FROM stock_lot_movement WHERE tenant_id = ?", Long.class, tenant))
                .isEqualTo(4000L);
        assertThat(count("SELECT count(*) FROM stock_movement WHERE tenant_id = ?")).as("the stock of the product does not move").isZero();
    }

    @Test
    void aSerialOfAnotherProductIsAuditedAndTheSaleStands() throws Exception {
        ObjectNode registration = registered(Uuid7.next());
        registration.putArray("serials").add("TP-0001");
        assertThat(push(SyncFixtures.operation(Uuid7.next(), "controlled_stock.registered", registration))).isEqualTo("accepted");

        ObjectNode sale = sale(Uuid7.next(), null);
        line(sale, Uuid7.next(), "Pulidora", 1000, 5_000).putArray("serials").add("TP-0001");

        assertThat(push(saleOperation(sale))).isEqualTo("accepted");

        assertThat(serialMovements("TP-0001")).containsExactly("registration");
        assertThat(count("SELECT count(*) FROM audit_log WHERE tenant_id = ? AND action = 'serial.duplicate'")).isEqualTo(1);
    }

    @Test
    void aWriteOffOfALotLeavesTheLotAndTheLedgersAreAppendOnly() throws Exception {
        UUID paint = Uuid7.next();
        ObjectNode registration = registered(paint);
        UUID lotId = Uuid7.next();
        lots(registration).add(lot(lotId, "L-12", "2026-11-01", 3000));
        assertThat(push(SyncFixtures.operation(Uuid7.next(), "controlled_stock.registered", registration))).isEqualTo("accepted");

        ObjectNode writeOff = SyncFixtures.stockAdjusted(Uuid7.next(), Uuid7.next(), owner);
        ObjectNode payload = (ObjectNode) writeOff.get("payload");
        payload.put("productId", paint.toString());
        payload.put("quantityMilli", -3000);
        payload.putObject("lot").put("lotId", lotId.toString()).put("code", "L-12").put("expiresOn", "2026-11-01");

        assertThat(push(writeOff)).isEqualTo("accepted");

        assertThat(admin.queryForList("SELECT kind FROM stock_lot_movement WHERE tenant_id = ? ORDER BY occurred_at, kind", String.class, tenant))
                .containsExactlyInAnyOrder("registration", "write_off");
        assertThat(admin.queryForObject("SELECT sum(quantity_milli) FROM stock_lot_movement WHERE tenant_id = ?", Long.class, tenant)).isZero();
        assertThatThrownBy(() -> admin.update("UPDATE stock_lot_movement SET quantity_milli = 1 WHERE tenant_id = ?", tenant))
                .hasMessageContaining("append-only");
    }

    private UUID createProduct(String name, String unit) throws Exception {
        UUID productId = Uuid7.next();
        ObjectNode payload = JSON.createObjectNode();
        payload.put("productId", productId.toString());
        payload.put("name", name);
        payload.put("unit", unit);
        payload.put("unitPriceE4", 1_200_000);
        payload.put("taxFactor", "rate");
        payload.put("taxRateBp", 1600);
        payload.putNull("unitCostE6");
        payload.putArray("barcodes");
        payload.put("isActive", true);
        payload.putNull("initialStock");
        payload.put("createdBy", owner.toString());
        payload.put("authorizedBy", owner.toString());
        assertThat(push(SyncFixtures.operation(Uuid7.next(), "product.created", payload))).isEqualTo("accepted");
        return productId;
    }

    private ObjectNode controlsSet(UUID changeId, UUID productId, String tracking, boolean ageRestricted) {
        ObjectNode payload = JSON.createObjectNode();
        payload.put("changeId", changeId.toString());
        payload.put("productId", productId.toString());
        payload.put("tracking", tracking);
        payload.put("ageRestricted", ageRestricted);
        payload.put("changedBy", owner.toString());
        payload.put("authorizedBy", owner.toString());
        return SyncFixtures.operation(Uuid7.next(), "product.controls_set", payload);
    }

    private ObjectNode registered(UUID productId) {
        ObjectNode payload = JSON.createObjectNode();
        payload.put("entryId", Uuid7.next().toString());
        payload.put("productId", productId.toString());
        payload.put("registeredBy", owner.toString());
        payload.put("authorizedBy", owner.toString());
        return payload;
    }

    /** A sale without lines yet; {@link #line} adds them and keeps the totals adding up. */
    private static ObjectNode sale(UUID saleId, UUID cashierId) {
        ObjectNode payload = JSON.createObjectNode();
        payload.put("saleId", saleId.toString());
        payload.put("folio", 7);
        payload.putNull("cashSessionId");
        if (cashierId == null) {
            payload.putNull("cashierId");
        } else {
            payload.put("cashierId", cashierId.toString());
        }
        payload.put("completedAt", OCCURRED_AT);
        payload.put("subtotalCents", 0);
        payload.put("taxCents", 0);
        payload.put("totalCents", 0);
        payload.putArray("lines");
        payload.putArray("payments");
        return payload;
    }

    /** A line of an exempt product, so its total is its subtotal, paid in cash. */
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

    private static ArrayNode lots(ObjectNode holder) {
        return holder.has("lots") ? (ArrayNode) holder.get("lots") : holder.putArray("lots");
    }

    private static ObjectNode lot(UUID lotId, String code, String expiresOn, long quantityMilli) {
        ObjectNode lot = JSON.createObjectNode();
        lot.put("lotId", lotId.toString());
        lot.put("code", code);
        if (expiresOn == null) {
            lot.putNull("expiresOn");
        } else {
            lot.put("expiresOn", expiresOn);
        }
        lot.put("quantityMilli", quantityMilli);
        return lot;
    }

    private static ObjectNode saleOperation(ObjectNode payload) {
        return SyncFixtures.operation(Uuid7.next(), "sale.completed", payload);
    }

    private List<String> serialMovements(String serialNumber) {
        return admin.queryForList("""
                SELECT m.kind FROM serial_movement m JOIN product_serial s ON s.tenant_id = m.tenant_id AND s.id = m.serial_id
                WHERE m.tenant_id = ? AND s.serial_number = ? ORDER BY m.occurred_at, m.id
                """, String.class, tenant, serialNumber);
    }

    private int count(String sql) {
        Integer value = admin.queryForObject(sql, Integer.class, tenant);
        return value == null ? 0 : value;
    }

    private String push(ObjectNode operation) throws Exception {
        String body = mvc.perform(post("/sync/push").with(DeviceFixtures.device(credential))
                        .contentType(MediaType.APPLICATION_JSON).content(batch(register, operation).toString()))
                .andExpect(status().isOk())
                .andReturn().getResponse().getContentAsString();
        return JSON.readTree(body).get("results").get(0).get("status").asString();
    }
}
