package io.github.mauriciotorrez1.pos.core.repairs.photos;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.jwt;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;

import io.github.mauriciotorrez1.pos.core.CoreApplication;
import io.github.mauriciotorrez1.pos.db.PostgresTestConfiguration;
import io.github.mauriciotorrez1.pos.id.Uuid7;
import io.github.mauriciotorrez1.pos.security.DeviceFixtures;
import java.nio.charset.StandardCharsets;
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
 * The photos of a repair through the real API and a real PostgreSQL with row-level security (F2-18, ADR 0164): a register
 * uploads a photo once however often it retries, the core refuses what is not a JPEG, PNG or WebP, what weighs too much and
 * what lies about its type, removes the location from what it keeps, never lets one business reach the order or the photos
 * of another, and only the owner and the manager read them, through signed addresses.
 */
@SpringBootTest(classes = CoreApplication.class, properties = "core.repairs.photos.storage=memory")
@AutoConfigureMockMvc
@Import(PostgresTestConfiguration.class)
class RepairPhotosTest {

    private static final JsonMapper JSON = JsonMapper.builder().build();
    private static final String TAKEN_BY = "0193a5c0-0000-7000-8000-000000000040";

    @Autowired
    private MockMvc mvc;

    @Autowired
    @Qualifier("adminJdbc")
    private JdbcTemplate admin;

    @Autowired
    private PhotoStorage storage;

    private final UUID tenant = Uuid7.next();
    private final UUID register = Uuid7.next();
    private String device;
    private UUID order;

    @BeforeEach
    void seed() {
        admin.update("INSERT INTO tenant (id, name) VALUES (?, 'Test business')", tenant);
        device = DeviceFixtures.enroll(admin, tenant, register);
        order = seedOrder(tenant, register, "TLAP-RC1-00001");
    }

    @Test
    void aPhotoIsKeptOnceEvenWhenTheRegisterRetriesIt() throws Exception {
        UUID photo = Uuid7.next();
        byte[] jpeg = PhotoSamples.jpeg(false);

        assertThat(upload(device, order, photo, "image/jpeg", jpeg).getStatus()).isEqualTo(201);
        MockHttpServletResponse again = upload(device, order, photo, "image/jpeg", jpeg);
        assertThat(again.getStatus()).isEqualTo(200);
        assertThat(JSON.readTree(again.getContentAsString()).path("status").asString()).isEqualTo("already_stored");

        assertThat(admin.queryForObject("SELECT count(*) FROM repair_photo WHERE tenant_id = ?", Integer.class, tenant)).isOne();
        String key = admin.queryForObject("SELECT object_key FROM repair_photo WHERE tenant_id = ? AND id = ?", String.class, tenant, photo);
        assertThat(key).isEqualTo(tenant + "/" + order + "/" + photo + ".jpg");
        assertThat(memory().get(key)).isPresent();
    }

    @Test
    void theSameIdWithAnotherFileIsAConflict() throws Exception {
        UUID photo = Uuid7.next();
        upload(device, order, photo, "image/jpeg", PhotoSamples.jpeg(false));

        MockHttpServletResponse other = upload(device, order, photo, "image/png", PhotoSamples.png(false));

        assertThat(other.getStatus()).isEqualTo(409);
        assertThat(codeOf(other)).isEqualTo("photo_id_conflict");
    }

    @Test
    void theCoreKeepsThePhotoWithoutItsLocation() throws Exception {
        UUID photo = Uuid7.next();

        assertThat(upload(device, order, photo, "image/jpeg", PhotoSamples.jpeg(true)).getStatus()).isEqualTo(201);

        String key = admin.queryForObject("SELECT object_key FROM repair_photo WHERE id = ?", String.class, photo);
        byte[] kept = memory().get(key).orElseThrow().bytes();
        assertThat(new String(kept, StandardCharsets.ISO_8859_1)).doesNotContain("GPS");
        assertThat(admin.queryForObject("SELECT size_bytes FROM repair_photo WHERE id = ?", Integer.class, photo)).isEqualTo(kept.length);
    }

    @Test
    void aFileThatIsNotAnAllowedImageOrLiesAboutItsTypeIsRefused() throws Exception {
        MockHttpServletResponse gif = upload(device, order, Uuid7.next(), "image/gif", "GIF89a....".getBytes(StandardCharsets.US_ASCII));
        assertThat(gif.getStatus()).isEqualTo(415);
        assertThat(codeOf(gif)).isEqualTo("unsupported_photo_type");

        MockHttpServletResponse svg = upload(device, order, Uuid7.next(), "image/png", "<svg/>".getBytes(StandardCharsets.US_ASCII));
        assertThat(svg.getStatus()).isEqualTo(415);

        MockHttpServletResponse mismatch = upload(device, order, Uuid7.next(), "image/png", PhotoSamples.jpeg(false));
        assertThat(mismatch.getStatus()).isEqualTo(415);
        assertThat(codeOf(mismatch)).isEqualTo("photo_type_mismatch");

        MockHttpServletResponse empty = upload(device, order, Uuid7.next(), "image/jpeg", new byte[0]);
        assertThat(empty.getStatus()).isEqualTo(400);

        assertThat(admin.queryForObject("SELECT count(*) FROM repair_photo WHERE tenant_id = ?", Integer.class, tenant)).isZero();
    }

    @Test
    void aPhotoAboveTwoMebibytesIsRefusedAndOneJustBelowIsKept() throws Exception {
        MockHttpServletResponse big = upload(device, order, Uuid7.next(), "image/jpeg", PhotoSamples.jpegOfSize(RepairPhotos.MAX_PHOTO_BYTES + 1));
        assertThat(big.getStatus()).isEqualTo(413);
        assertThat(codeOf(big)).isEqualTo("photo_too_large");

        assertThat(upload(device, order, Uuid7.next(), "image/jpeg", PhotoSamples.jpegOfSize(RepairPhotos.MAX_PHOTO_BYTES)).getStatus())
                .isEqualTo(201);
    }

    @Test
    void anIdThatIsNotAUuidV7IsRefused() throws Exception {
        MockHttpServletResponse refused = upload(device, order, UUID.randomUUID(), "image/jpeg", PhotoSamples.jpeg(false));

        assertThat(refused.getStatus()).isEqualTo(400);
        assertThat(codeOf(refused)).isEqualTo("invalid_photo_id");
    }

    @Test
    void anOrderKeepsAtMostTenPhotos() throws Exception {
        for (int index = 0; index < RepairPhotos.MAX_PHOTOS_PER_ORDER; index++) {
            assertThat(upload(device, order, Uuid7.next(), "image/jpeg", PhotoSamples.jpeg(false)).getStatus()).isEqualTo(201);
        }

        MockHttpServletResponse eleventh = upload(device, order, Uuid7.next(), "image/jpeg", PhotoSamples.jpeg(false));

        assertThat(eleventh.getStatus()).isEqualTo(422);
        assertThat(codeOf(eleventh)).isEqualTo("too_many_photos");
    }

    @Test
    void aPhotoOfAnOrderThatHasNotArrivedYetWaitsInTheRegister() throws Exception {
        MockHttpServletResponse early = upload(device, Uuid7.next(), Uuid7.next(), "image/jpeg", PhotoSamples.jpeg(false));

        assertThat(early.getStatus()).isEqualTo(404);
        assertThat(codeOf(early)).isEqualTo("repair_order_not_found");
    }

    @Test
    void aRegisterOfAnotherBusinessNeverReachesTheOrderNorThePhotos() throws Exception {
        UUID photo = Uuid7.next();
        upload(device, order, photo, "image/jpeg", PhotoSamples.jpeg(false));
        UUID otherTenant = Uuid7.next();
        admin.update("INSERT INTO tenant (id, name) VALUES (?, 'Other business')", otherTenant);
        UUID otherRegister = Uuid7.next();
        String otherDevice = DeviceFixtures.enroll(admin, otherTenant, otherRegister);

        MockHttpServletResponse cross = upload(otherDevice, order, Uuid7.next(), "image/jpeg", PhotoSamples.jpeg(false));
        assertThat(cross.getStatus()).isEqualTo(404);

        MockHttpServletResponse otherOwner = mvc.perform(get("/repairs/" + order + "/photos").with(token(otherTenant, "owner")))
                .andReturn().getResponse();
        assertThat(otherOwner.getStatus()).isEqualTo(404);
        assertThat(otherOwner.getContentAsString()).doesNotContain(photo.toString());
    }

    @Test
    void theOwnerAndTheManagerReadThePhotosThroughShortSignedAddresses() throws Exception {
        UUID first = Uuid7.next();
        UUID second = Uuid7.next();
        upload(device, order, second, "image/webp", PhotoSamples.webp(false), "2026-12-27T10:05:00-06:00");
        upload(device, order, first, "image/jpeg", PhotoSamples.jpeg(false), "2026-12-27T10:00:00-06:00");

        for (String role : new String[] {"owner", "manager"}) {
            MockHttpServletResponse listed = mvc.perform(get("/repairs/" + order + "/photos").with(token(tenant, role)))
                    .andReturn().getResponse();
            assertThat(listed.getStatus()).as(role).isEqualTo(200);
            JsonNode photos = JSON.readTree(listed.getContentAsString()).path("photos");
            assertThat(photos).hasSize(2);
            assertThat(photos.get(0).path("id").asString()).isEqualTo(first.toString());
            assertThat(photos.get(1).path("contentType").asString()).isEqualTo("image/webp");
            assertThat(photos.get(0).path("url").asString()).startsWith("memory:").endsWith("expiresIn=300");
            assertThat(photos.get(0).path("sha256").asString()).hasSize(64);
        }
    }

    @Test
    void aCashierAPersonUploadingAndARegisterReadingAreRefused() throws Exception {
        assertThat(mvc.perform(get("/repairs/" + order + "/photos").with(token(tenant, "cashier"))).andReturn().getResponse().getStatus())
                .isEqualTo(403);
        assertThat(mvc.perform(get("/repairs/" + order + "/photos").with(DeviceFixtures.device(device))).andReturn().getResponse()
                .getStatus()).isIn(401, 403);
        MockHttpServletResponse byOwner = mvc.perform(put("/repairs/" + order + "/photos/" + Uuid7.next())
                        .queryParam("takenAt", "2026-12-27T10:00:00-06:00").queryParam("takenBy", TAKEN_BY)
                        .contentType("image/jpeg").content(PhotoSamples.jpeg(false)).with(token(tenant, "owner")))
                .andReturn().getResponse();
        assertThat(byOwner.getStatus()).isIn(401, 403);
        assertThat(mvc.perform(get("/repairs/" + order + "/photos")).andReturn().getResponse().getStatus()).isEqualTo(401);
    }

    @Test
    void thePhotoRowsOnlyGrow() {
        UUID photo = Uuid7.next();
        admin.update("""
                INSERT INTO repair_photo (tenant_id, id, order_id, register_id, object_key, content_type, size_bytes, sha256, taken_at, taken_by)
                VALUES (?, ?, ?, ?, 'k', 'image/jpeg', 10, ?, now(), ?)
                """, tenant, photo, order, register, "a".repeat(64), UUID.fromString(TAKEN_BY));

        org.assertj.core.api.Assertions.assertThatThrownBy(() -> admin.update("DELETE FROM repair_photo WHERE id = ?", photo))
                .isInstanceOf(org.springframework.dao.DataAccessException.class);
    }

    private MockHttpServletResponse upload(String credential, UUID orderId, UUID photoId, String type, byte[] bytes) throws Exception {
        return upload(credential, orderId, photoId, type, bytes, "2026-12-27T10:00:00-06:00");
    }

    private MockHttpServletResponse upload(String credential, UUID orderId, UUID photoId, String type, byte[] bytes, String takenAt)
            throws Exception {
        return mvc.perform(put("/repairs/" + orderId + "/photos/" + photoId)
                        .queryParam("takenAt", takenAt).queryParam("takenBy", TAKEN_BY)
                        .contentType(type).content(bytes).with(DeviceFixtures.device(credential)))
                .andReturn().getResponse();
    }

    private UUID seedOrder(UUID business, UUID registerId, String folio) {
        UUID id = Uuid7.next();
        admin.update("""
                INSERT INTO repair_order (tenant_id, id, op_id, register_id, folio, customer_name, customer_phone, device, reported_fault,
                    deposit_cents, received_by, received_at)
                VALUES (?, ?, ?, ?, ?, 'Ana', '5512345678', 'Taladro', 'No enciende', 0, ?, ?)
                """, business, id, Uuid7.next(), registerId, folio, UUID.fromString(TAKEN_BY), Timestamp.from(Instant.now()));
        return id;
    }

    private InMemoryPhotoStorage memory() {
        return (InMemoryPhotoStorage) storage;
    }

    private static String codeOf(MockHttpServletResponse response) throws Exception {
        return JSON.readTree(response.getContentAsString()).path("code").asString();
    }

    private JwtRequestPostProcessor token(UUID business, String role) {
        String subject = role + "-" + business;
        admin.update("INSERT INTO app_user (id, tenant_id, display_name, role, idp_subject) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING",
                Uuid7.next(), business, role, role, subject);
        return jwt().jwt(token -> token.subject(subject).claim("tenant_id", business.toString()).claim("aal", "aal2"));
    }
}
