package io.github.mauriciotorrez1.pos.core.repairs.photos;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/**
 * The adapter of Supabase Storage against a fake HTTP server (ADR 0164): it creates the private bucket once with the limits
 * of a photo, uploads with the secret key and upsert, signs short addresses, and never leaks the key in an error.
 */
class SupabasePhotoStorageTest {

    private static final String SECRET = "sb_secret_test_only";

    private record Seen(String method, String path, String apikey, String upsert, String contentType, String body) {
    }

    private final List<Seen> seen = new CopyOnWriteArrayList<>();
    private HttpServer server;
    private volatile int bucketStatus = 200;
    private volatile int objectStatus = 200;

    @BeforeEach
    void start() throws IOException {
        server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/", exchange -> {
            String body = new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.ISO_8859_1);
            String path = exchange.getRequestURI().getPath();
            seen.add(new Seen(exchange.getRequestMethod(), path, exchange.getRequestHeaders().getFirst("apikey"),
                    exchange.getRequestHeaders().getFirst("x-upsert"), exchange.getRequestHeaders().getFirst("Content-Type"), body));
            int status;
            byte[] answer;
            if (path.equals("/storage/v1/bucket")) {
                status = bucketStatus;
                answer = "{}".getBytes(StandardCharsets.UTF_8);
            } else if (path.startsWith("/storage/v1/object/sign/")) {
                status = 200;
                answer = ("{\"signedURL\":\"/object/sign/" + path.substring("/storage/v1/object/sign/".length()) + "?token=abc\"}")
                        .getBytes(StandardCharsets.UTF_8);
            } else {
                status = objectStatus;
                answer = "{\"Key\":\"x\"}".getBytes(StandardCharsets.UTF_8);
            }
            exchange.getResponseHeaders().add("Content-Type", "application/json");
            exchange.sendResponseHeaders(status, answer.length);
            exchange.getResponseBody().write(answer);
            exchange.close();
        });
        server.start();
    }

    @AfterEach
    void stop() {
        server.stop(0);
    }

    private SupabasePhotoStorage storage() {
        return new SupabasePhotoStorage(new PhotoStorageProperties("supabase", "http://127.0.0.1:" + server.getAddress().getPort() + "/",
                SECRET, "repair-photos-test", Duration.ofSeconds(2), Duration.ofSeconds(5)));
    }

    @Test
    void theFirstPhotoCreatesAPrivateBucketWithTheLimitsOfAPhotoAndEveryPhotoIsUpserted() {
        SupabasePhotoStorage storage = storage();
        byte[] jpeg = PhotoSamples.jpeg(false);

        storage.put("t/o/p1.jpg", jpeg, "image/jpeg");
        storage.put("t/o/p2.jpg", jpeg, "image/jpeg");

        assertThat(seen).extracting(Seen::path)
                .containsExactly("/storage/v1/bucket", "/storage/v1/object/repair-photos-test/t/o/p1.jpg",
                        "/storage/v1/object/repair-photos-test/t/o/p2.jpg");
        Seen bucket = seen.getFirst();
        assertThat(bucket.body()).contains("\"public\":false").contains("\"file_size_limit\":2097152").contains("image/webp");
        Seen object = seen.get(1);
        assertThat(object.apikey()).isEqualTo(SECRET);
        assertThat(object.upsert()).isEqualTo("true");
        assertThat(object.contentType()).isEqualTo("image/jpeg");
        assertThat(object.body().getBytes(StandardCharsets.ISO_8859_1)).isEqualTo(jpeg);
    }

    @Test
    void aBucketThatAlreadyExistsIsFine() {
        bucketStatus = 409;

        storage().put("t/o/p.png", PhotoSamples.png(false), "image/png");

        assertThat(seen).hasSize(2);
    }

    @Test
    void anAddressIsSignedForTheAskedTime() {
        URI url = storage().signedUrl("t/o/p.jpg", Duration.ofMinutes(5));

        assertThat(url.toString()).isEqualTo("http://127.0.0.1:" + server.getAddress().getPort()
                + "/storage/v1/object/sign/repair-photos-test/t/o/p.jpg?token=abc");
        assertThat(seen.getFirst().body()).isEqualTo("{\"expiresIn\":300}");
    }

    @Test
    void aRefusedUploadIsUnavailableAndNeverNamesTheKey() {
        objectStatus = 500;

        assertThatThrownBy(() -> storage().put("t/o/p.jpg", PhotoSamples.jpeg(false), "image/jpeg"))
                .isInstanceOf(PhotoStorageUnavailableException.class)
                .satisfies(failure -> assertThat(failure.getMessage()).doesNotContain(SECRET));
    }

    @Test
    void theFilesOfAnErasureLeaveInOneCallAndAMissingBucketIsNothingToRemove() {
        storage().delete(List.of("t/o/p1.jpg", "t/o/p2.webp"));

        Seen removal = seen.getFirst();
        assertThat(removal.method()).isEqualTo("DELETE");
        assertThat(removal.path()).isEqualTo("/storage/v1/object/repair-photos-test");
        assertThat(removal.apikey()).isEqualTo(SECRET);
        assertThat(removal.body()).isEqualTo("{\"prefixes\":[\"t/o/p1.jpg\",\"t/o/p2.webp\"]}");

        objectStatus = 404;
        storage().delete(List.of("t/o/p1.jpg"));
        storage().delete(List.of());
        assertThat(seen).hasSize(2);
    }

    @Test
    void aRefusedRemovalIsUnavailableSoTheOutboxRetriesIt() {
        objectStatus = 503;

        assertThatThrownBy(() -> storage().delete(List.of("t/o/p.jpg")))
                .isInstanceOf(PhotoStorageUnavailableException.class)
                .satisfies(failure -> assertThat(failure.getMessage()).doesNotContain(SECRET));
    }

    @Test
    void withoutItsKeyTheStorageIsUnavailableAndCallsNobody() {
        SupabasePhotoStorage storage = new SupabasePhotoStorage(new PhotoStorageProperties("supabase", "", "", "repair-photos",
                Duration.ofSeconds(1), Duration.ofSeconds(1)));

        assertThatThrownBy(() -> storage.put("t/o/p.jpg", PhotoSamples.jpeg(false), "image/jpeg"))
                .isInstanceOf(PhotoStorageUnavailableException.class);
        assertThatThrownBy(() -> storage.signedUrl("t/o/p.jpg", Duration.ofMinutes(5))).isInstanceOf(PhotoStorageUnavailableException.class);
        assertThat(seen).isEmpty();
    }
}
