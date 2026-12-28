package io.github.mauriciotorrez1.pos.core.repairs.photos;

import io.github.mauriciotorrez1.pos.core.repairs.photos.PhotoImage.InvalidImageException;
import io.github.mauriciotorrez1.pos.core.repairs.photos.PhotoImage.Kind;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.HexFormat;
import java.util.List;
import java.util.UUID;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * The photos of a repair order (F2-18, ADR 0164). A register uploads each one with the UUIDv7 it chose; the core checks its
 * real type and size, removes its metadata, keeps the file in the private storage and only its metadata in
 * {@code repair_photo}. Whoever may see them receives addresses signed for a few minutes. The row-level security of the
 * database keeps every business apart: an order of another business does not exist here.
 */
@Service
public class RepairPhotos {

    /** The largest photo the core keeps: 2 MiB, far above a photo the register compressed. */
    public static final int MAX_PHOTO_BYTES = 2 * 1024 * 1024;
    /** The most photos one order keeps. */
    public static final int MAX_PHOTOS_PER_ORDER = 10;
    /** How long a signed address works. */
    static final Duration URL_LIFETIME = Duration.ofMinutes(5);

    private static final String LOCK_ORDER = "SELECT pg_advisory_xact_lock(hashtextextended(?::text, 1))";
    private static final String ORDER_EXISTS = "SELECT count(*) FROM repair_order WHERE id = ?";
    private static final String ERASED_AT = "SELECT erased_at FROM repair_photo_erasure WHERE order_id = ?";
    private static final String PHOTO_SHA = "SELECT sha256 FROM repair_photo WHERE id = ? AND order_id = ?";
    private static final String PHOTO_ID_TAKEN = "SELECT count(*) FROM repair_photo WHERE id = ?";
    private static final String PHOTO_COUNT = "SELECT count(*) FROM repair_photo WHERE order_id = ?";
    private static final String INSERT_PHOTO = """
            INSERT INTO repair_photo (id, order_id, register_id, object_key, content_type, size_bytes, sha256, taken_at, taken_by)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """;
    private static final String LIST_PHOTOS = """
            SELECT id, object_key, content_type, size_bytes, sha256, taken_at, taken_by
            FROM repair_photo WHERE order_id = ? ORDER BY taken_at, id
            """;

    private final JdbcTemplate jdbc;
    private final PhotoStorage storage;
    private final Clock clock;

    @Autowired
    RepairPhotos(JdbcTemplate jdbc, PhotoStorage storage) {
        this(jdbc, storage, Clock.systemUTC());
    }

    RepairPhotos(JdbcTemplate jdbc, PhotoStorage storage, Clock clock) {
        this.jdbc = jdbc;
        this.storage = storage;
        this.clock = clock;
    }

    /**
     * A photo as a register uploads it.
     *
     * @param tenantId     the business of the register
     * @param registerId   the register
     * @param orderId      the repair order
     * @param photoId      the UUIDv7 the register chose, which is the idempotency key
     * @param declaredType the {@code Content-Type} the register sent
     * @param bytes        the file
     * @param takenAt      when the photo was taken
     * @param takenBy      who was signed in at the register
     */
    public record Upload(UUID tenantId, UUID registerId, UUID orderId, UUID photoId, String declaredType, byte[] bytes,
            OffsetDateTime takenAt, UUID takenBy) {
    }

    /** What happened to an upload. */
    public enum Outcome {
        /** The photo is new and was kept. */
        CREATED,
        /** The same photo was already kept; nothing changed. */
        ALREADY_STORED
    }

    /**
     * A photo with its signed address.
     *
     * @param id           the photo
     * @param contentType  its media type
     * @param sizeBytes    its size
     * @param sha256       the SHA-256 of the file
     * @param takenAt      when it was taken
     * @param takenBy      who took it
     * @param url          the address that reads it
     * @param urlExpiresAt when that address stops working
     */
    public record PhotoView(UUID id, String contentType, int sizeBytes, String sha256, OffsetDateTime takenAt, UUID takenBy,
            String url, Instant urlExpiresAt) {
    }

    /**
     * The photos of an order as a reader sees them.
     *
     * @param photos   the photos, oldest first; empty once they were erased
     * @param erasedAt when they were erased because the customer asked to erase their data (ADR 0167), or {@code null}
     */
    public record PhotoListing(List<PhotoView> photos, Instant erasedAt) {
    }

    /** An upload the core refuses, with the status and the code the register reads. */
    public static final class PhotoRejectedException extends RuntimeException {

        private static final long serialVersionUID = 1L;

        private final HttpStatus status;
        private final String code;

        PhotoRejectedException(HttpStatus status, String code, String message) {
            super(message);
            this.status = status;
            this.code = code;
        }

        /**
         * @return the HTTP status of the answer
         */
        public HttpStatus status() {
            return status;
        }

        /**
         * @return the stable code of the reason
         */
        public String code() {
            return code;
        }
    }

    /**
     * Keeps a photo once. The same id with the same file answers {@link Outcome#ALREADY_STORED}; with another file, 409.
     *
     * @param upload the photo
     * @return whether it was new
     * @throws PhotoRejectedException if the photo is invalid, its order is unknown or the order is full
     * @throws PhotoStorageUnavailableException if the storage cannot keep it now
     */
    @Transactional
    public Outcome store(Upload upload) {
        Kind kind = checkedKind(upload);
        byte[] clean;
        try {
            clean = PhotoImage.stripMetadata(kind, upload.bytes());
        } catch (InvalidImageException broken) {
            throw new PhotoRejectedException(HttpStatus.UNSUPPORTED_MEDIA_TYPE, "invalid_photo", broken.getMessage());
        }
        String sha256 = sha256(clean);

        jdbc.queryForObject(LOCK_ORDER, Object.class, upload.orderId().toString());
        requireOrder(upload.orderId());
        if (erasedAt(upload.orderId()) != null) {
            // 409 is final for the register: it stops retrying a photo of a customer who asked to be erased.
            throw new PhotoRejectedException(HttpStatus.CONFLICT, "photos_erased",
                    "The customer of the order asked to erase their data, so no photo of it is kept");
        }
        List<String> existing = jdbc.queryForList(PHOTO_SHA, String.class, upload.photoId(), upload.orderId());
        if (!existing.isEmpty()) {
            if (existing.getFirst().equals(sha256)) {
                return Outcome.ALREADY_STORED;
            }
            throw new PhotoRejectedException(HttpStatus.CONFLICT, "photo_id_conflict", "The photo id already has another file");
        }
        if (count(PHOTO_ID_TAKEN, upload.photoId()) > 0) {
            throw new PhotoRejectedException(HttpStatus.CONFLICT, "photo_id_conflict", "The photo id belongs to another order");
        }
        if (count(PHOTO_COUNT, upload.orderId()) >= MAX_PHOTOS_PER_ORDER) {
            throw new PhotoRejectedException(HttpStatus.UNPROCESSABLE_CONTENT, "too_many_photos",
                    "An order keeps at most " + MAX_PHOTOS_PER_ORDER + " photos");
        }
        String key = upload.tenantId() + "/" + upload.orderId() + "/" + upload.photoId() + "." + kind.extension();
        // The file goes first: if the row then fails, the retry replaces the same object and writes the row.
        storage.put(key, clean, kind.contentType());
        jdbc.update(INSERT_PHOTO, upload.photoId(), upload.orderId(), upload.registerId(), key, kind.contentType(), clean.length,
                sha256, upload.takenAt(), upload.takenBy());
        return Outcome.CREATED;
    }

    /**
     * Lists the photos of an order with addresses signed for {@link #URL_LIFETIME}.
     *
     * @param orderId the repair order
     * @return the photos, oldest first, or none with the moment they were erased
     * @throws PhotoRejectedException with 404 if the business has no such order
     * @throws PhotoStorageUnavailableException if the storage cannot sign now
     */
    @Transactional(readOnly = true)
    public PhotoListing list(UUID orderId) {
        requireOrder(orderId);
        Instant erasedAt = erasedAt(orderId);
        if (erasedAt != null) {
            return new PhotoListing(List.of(), erasedAt);
        }
        Instant expiresAt = clock.instant().plus(URL_LIFETIME);
        return new PhotoListing(jdbc.query(LIST_PHOTOS, (row, index) -> new PhotoView(row.getObject("id", UUID.class), row.getString("content_type"),
                row.getInt("size_bytes"), row.getString("sha256"),
                row.getObject("taken_at", OffsetDateTime.class).withOffsetSameInstant(ZoneOffset.UTC),
                row.getObject("taken_by", UUID.class),
                storage.signedUrl(row.getString("object_key"), URL_LIFETIME).toString(), expiresAt), orderId), null);
    }

    private Instant erasedAt(UUID orderId) {
        return jdbc.queryForList(ERASED_AT, OffsetDateTime.class, orderId).stream().findFirst().map(OffsetDateTime::toInstant)
                .orElse(null);
    }

    private static Kind checkedKind(Upload upload) {
        if (upload.photoId().version() != 7) {
            throw new PhotoRejectedException(HttpStatus.BAD_REQUEST, "invalid_photo_id", "The photo id must be a UUIDv7");
        }
        if (upload.bytes().length == 0) {
            throw new PhotoRejectedException(HttpStatus.BAD_REQUEST, "empty_photo", "The photo is empty");
        }
        if (upload.bytes().length > MAX_PHOTO_BYTES) {
            throw new PhotoRejectedException(HttpStatus.CONTENT_TOO_LARGE, "photo_too_large",
                    "A photo may weigh at most " + MAX_PHOTO_BYTES + " bytes");
        }
        Kind declared = Kind.ofContentType(upload.declaredType()).orElseThrow(() -> new PhotoRejectedException(
                HttpStatus.UNSUPPORTED_MEDIA_TYPE, "unsupported_photo_type", "A photo must be a JPEG, PNG or WebP image"));
        Kind real = PhotoImage.sniff(upload.bytes()).orElseThrow(() -> new PhotoRejectedException(
                HttpStatus.UNSUPPORTED_MEDIA_TYPE, "unsupported_photo_type", "The file is not a JPEG, PNG or WebP image"));
        if (real != declared) {
            throw new PhotoRejectedException(HttpStatus.UNSUPPORTED_MEDIA_TYPE, "photo_type_mismatch",
                    "The file is not the type it claims to be");
        }
        return real;
    }

    private void requireOrder(UUID orderId) {
        if (count(ORDER_EXISTS, orderId) == 0) {
            throw new PhotoRejectedException(HttpStatus.NOT_FOUND, "repair_order_not_found",
                    "The business has no repair order with that id yet");
        }
    }

    private long count(String sql, UUID id) {
        Long count = jdbc.queryForObject(sql, Long.class, id);
        return count == null ? 0 : count;
    }

    private static String sha256(byte[] bytes) {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(bytes));
        } catch (NoSuchAlgorithmException impossible) {
            throw new IllegalStateException("Every JVM has SHA-256", impossible);
        }
    }
}
