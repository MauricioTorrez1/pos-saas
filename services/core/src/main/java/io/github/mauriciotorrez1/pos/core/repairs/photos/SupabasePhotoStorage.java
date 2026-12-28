package io.github.mauriciotorrez1.pos.core.repairs.photos;

import java.net.URI;
import java.net.http.HttpClient;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicBoolean;
import org.springframework.http.HttpMethod;
import org.springframework.http.MediaType;
import org.springframework.http.client.JdkClientHttpRequestFactory;
import org.springframework.web.client.RestClient;
import org.springframework.web.client.RestClientException;

/**
 * Keeps the photos in a private bucket of Supabase Storage (ADR 0164), with the secret key of the project. The bucket is
 * created the first time, private, with the size and type limits of a photo; {@code storage.objects} has no policy for
 * {@code anon} or {@code authenticated}, so only this key reads or writes it. Nothing of the answer, the address or the key
 * goes into exceptions or logs.
 */
final class SupabasePhotoStorage implements PhotoStorage {

    /** The largest object the bucket accepts, the same limit the core checks. */
    static final long MAX_OBJECT_BYTES = RepairPhotos.MAX_PHOTO_BYTES;
    static final List<String> ALLOWED_TYPES = List.of("image/jpeg", "image/png", "image/webp");

    private final PhotoStorageProperties properties;
    private final RestClient restClient;
    private final AtomicBoolean bucketReady = new AtomicBoolean(false);

    SupabasePhotoStorage(PhotoStorageProperties properties) {
        this.properties = properties;
        HttpClient httpClient = HttpClient.newBuilder().connectTimeout(properties.connectTimeout()).build();
        JdkClientHttpRequestFactory factory = new JdkClientHttpRequestFactory(httpClient);
        factory.setReadTimeout(properties.readTimeout());
        RestClient.Builder builder = RestClient.builder().requestFactory(factory);
        this.restClient = properties.isConfigured() ? builder.baseUrl(storageRoot()).build() : builder.build();
    }

    @Override
    public void put(String key, byte[] bytes, String contentType) {
        requireConfigured();
        ensureBucket();
        try {
            restClient.post().uri("/object/" + properties.bucket() + "/" + key)
                    .header("apikey", properties.secretKey())
                    .header("x-upsert", "true")
                    .contentType(MediaType.parseMediaType(contentType))
                    .body(bytes)
                    .exchange((request, response) -> {
                        if (!response.getStatusCode().is2xxSuccessful()) {
                            throw new PhotoStorageUnavailableException("The storage refused the photo");
                        }
                        return null;
                    });
        } catch (RestClientException failure) {
            throw new PhotoStorageUnavailableException("The storage did not answer");
        }
    }

    @Override
    public URI signedUrl(String key, Duration ttl) {
        requireConfigured();
        try {
            SignedUrl signed = restClient.post().uri("/object/sign/" + properties.bucket() + "/" + key)
                    .header("apikey", properties.secretKey())
                    .contentType(MediaType.APPLICATION_JSON)
                    .body(Map.of("expiresIn", ttl.toSeconds()))
                    .exchange((request, response) -> {
                        if (!response.getStatusCode().is2xxSuccessful()) {
                            throw new PhotoStorageUnavailableException("The storage did not sign the photo");
                        }
                        return response.bodyTo(SignedUrl.class);
                    });
            if (signed == null || signed.signedURL() == null || !signed.signedURL().startsWith("/")) {
                throw new PhotoStorageUnavailableException("The storage did not sign the photo");
            }
            return URI.create(storageRoot() + signed.signedURL());
        } catch (RestClientException failure) {
            throw new PhotoStorageUnavailableException("The storage did not answer");
        }
    }

    @Override
    public void delete(List<String> keys) {
        if (keys.isEmpty()) {
            return;
        }
        requireConfigured();
        try {
            // One call removes every object of the list; a key that is not there is simply not in the answer.
            restClient.method(HttpMethod.DELETE).uri("/object/" + properties.bucket())
                    .header("apikey", properties.secretKey())
                    .contentType(MediaType.APPLICATION_JSON)
                    .body(Map.of("prefixes", keys))
                    .exchange((request, response) -> {
                        // 404: the bucket was never created, so there is nothing to remove.
                        if (!response.getStatusCode().is2xxSuccessful() && response.getStatusCode().value() != 404) {
                            throw new PhotoStorageUnavailableException("The storage did not remove the photos");
                        }
                        return null;
                    });
        } catch (RestClientException failure) {
            throw new PhotoStorageUnavailableException("The storage did not answer");
        }
    }

    /** Creates the private bucket once per process; an existing bucket is fine. */
    private void ensureBucket() {
        if (bucketReady.get()) {
            return;
        }
        try {
            restClient.post().uri("/bucket")
                    .header("apikey", properties.secretKey())
                    .contentType(MediaType.APPLICATION_JSON)
                    .body(Map.of("id", properties.bucket(), "name", properties.bucket(), "public", false,
                            "file_size_limit", MAX_OBJECT_BYTES, "allowed_mime_types", ALLOWED_TYPES))
                    .exchange((request, response) -> {
                        int status = response.getStatusCode().value();
                        // Storage answers 409 (or 400 with "already exists" in older versions) for a bucket that exists.
                        if (!response.getStatusCode().is2xxSuccessful() && status != 409 && status != 400) {
                            throw new PhotoStorageUnavailableException("The storage did not create the bucket");
                        }
                        return null;
                    });
            bucketReady.set(true);
        } catch (RestClientException failure) {
            throw new PhotoStorageUnavailableException("The storage did not answer");
        }
    }

    private String storageRoot() {
        return properties.url().strip().replaceAll("/+$", "") + "/storage/v1";
    }

    private void requireConfigured() {
        if (!properties.isConfigured()) {
            throw new PhotoStorageUnavailableException("The storage of the photos is not configured");
        }
    }

    /**
     * The answer of the signing endpoint.
     *
     * @param signedURL the path, relative to {@code /storage/v1}, with its token
     */
    record SignedUrl(String signedURL) {
    }
}
