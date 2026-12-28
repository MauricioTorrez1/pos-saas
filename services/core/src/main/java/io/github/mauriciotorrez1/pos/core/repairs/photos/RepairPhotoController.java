package io.github.mauriciotorrez1.pos.core.repairs.photos;

import io.github.mauriciotorrez1.pos.core.identity.DeviceIdentity;
import io.github.mauriciotorrez1.pos.core.repairs.photos.RepairPhotos.Outcome;
import io.github.mauriciotorrez1.pos.core.repairs.photos.RepairPhotos.PhotoRejectedException;
import io.github.mauriciotorrez1.pos.core.repairs.photos.RepairPhotos.PhotoView;
import io.github.mauriciotorrez1.pos.core.repairs.photos.RepairPhotos.Upload;
import jakarta.servlet.http.HttpServletRequest;
import java.io.IOException;
import java.io.InputStream;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.format.DateTimeParseException;
import java.util.List;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.http.ProblemDetail;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.Authentication;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/**
 * {@code /repairs/{orderId}/photos}: a register uploads the photos it took when it received a device, with its device
 * credential, and whoever holds {@code repair.photo.view} lists them with addresses signed for five minutes (F2-18,
 * ADR 0164). No photo is ever public.
 */
@RestController
class RepairPhotoController {

    private final RepairPhotos photos;

    RepairPhotoController(RepairPhotos photos) {
        this.photos = photos;
    }

    /**
     * Uploads one photo. The body is the image itself, never read beyond {@link RepairPhotos#MAX_PHOTO_BYTES} plus one byte.
     *
     * @param orderId        the repair order
     * @param photoId        the UUIDv7 the register chose
     * @param takenAt        when it was taken, ISO-8601 with offset
     * @param takenBy        who was signed in at the register
     * @param contentType    the type of the image
     * @param request        the request, to read the body with a limit
     * @param authentication the register
     * @return 201 for a new photo, 200 for one already kept
     * @throws IOException if the body cannot be read
     */
    @PutMapping("/repairs/{orderId}/photos/{photoId}")
    ResponseEntity<StoredReply> upload(@PathVariable UUID orderId, @PathVariable UUID photoId, @RequestParam String takenAt,
            @RequestParam UUID takenBy, @RequestHeader(name = "Content-Type", required = false) String contentType,
            HttpServletRequest request, Authentication authentication) throws IOException {
        DeviceIdentity device = (DeviceIdentity) authentication.getPrincipal();
        if (request.getContentLengthLong() > RepairPhotos.MAX_PHOTO_BYTES) {
            throw tooLarge();
        }
        byte[] bytes;
        try (InputStream body = request.getInputStream()) {
            bytes = body.readNBytes(RepairPhotos.MAX_PHOTO_BYTES + 1);
        }
        if (bytes.length > RepairPhotos.MAX_PHOTO_BYTES) {
            throw tooLarge();
        }
        Outcome outcome = photos.store(new Upload(device.tenantId(), device.registerId(), orderId, photoId, contentType, bytes,
                moment(takenAt), takenBy));
        return ResponseEntity.status(outcome == Outcome.CREATED ? HttpStatus.CREATED : HttpStatus.OK)
                .body(new StoredReply(photoId, outcome == Outcome.CREATED ? "created" : "already_stored"));
    }

    /**
     * Lists the photos of an order.
     *
     * @param orderId the repair order
     * @return the photos with their signed addresses
     */
    @GetMapping("/repairs/{orderId}/photos")
    PhotoList list(@PathVariable UUID orderId) {
        RepairPhotos.PhotoListing listing = photos.list(orderId);
        return new PhotoList(listing.photos(), listing.erasedAt());
    }

    @ExceptionHandler(PhotoRejectedException.class)
    ProblemDetail rejected(PhotoRejectedException rejected) {
        return problem(rejected.status(), rejected.code(), rejected.getMessage());
    }

    @ExceptionHandler(PhotoStorageUnavailableException.class)
    ProblemDetail unavailable(PhotoStorageUnavailableException unavailable) {
        return problem(HttpStatus.SERVICE_UNAVAILABLE, "photo_storage_unavailable", unavailable.getMessage());
    }

    private static OffsetDateTime moment(String text) {
        try {
            return OffsetDateTime.parse(text);
        } catch (DateTimeParseException invalid) {
            throw new PhotoRejectedException(HttpStatus.BAD_REQUEST, "invalid_taken_at", "takenAt must be an ISO-8601 moment with offset");
        }
    }

    private static PhotoRejectedException tooLarge() {
        return new PhotoRejectedException(HttpStatus.CONTENT_TOO_LARGE, "photo_too_large",
                "A photo may weigh at most " + RepairPhotos.MAX_PHOTO_BYTES + " bytes");
    }

    private static ProblemDetail problem(HttpStatus status, String code, String detail) {
        ProblemDetail problem = ProblemDetail.forStatusAndDetail(status, detail);
        problem.setProperty("code", code);
        return problem;
    }

    /**
     * The answer of an upload.
     *
     * @param id     the photo
     * @param status {@code created} or {@code already_stored}
     */
    record StoredReply(UUID id, String status) {
    }

    /**
     * The photos of an order.
     *
     * @param photos   oldest first; empty once they were erased
     * @param erasedAt when they were erased because the customer asked to erase their data, or {@code null}
     */
    record PhotoList(List<PhotoView> photos, Instant erasedAt) {
    }
}
