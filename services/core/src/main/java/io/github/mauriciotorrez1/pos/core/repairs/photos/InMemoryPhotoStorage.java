package io.github.mauriciotorrez1.pos.core.repairs.photos;

import java.net.URI;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.ConcurrentHashMap;

/**
 * Keeps the photos in memory, for development without Supabase Storage and for the tests (ADR 0164). Its addresses use the
 * {@code memory:} scheme, so nothing outside the process can read them; it is never used in production.
 */
final class InMemoryPhotoStorage implements PhotoStorage {

    /**
     * A stored object.
     *
     * @param bytes       the file
     * @param contentType its media type
     */
    record StoredObject(byte[] bytes, String contentType) {
    }

    private final Map<String, StoredObject> objects = new ConcurrentHashMap<>();

    @Override
    public void put(String key, byte[] bytes, String contentType) {
        objects.put(key, new StoredObject(bytes.clone(), contentType));
    }

    @Override
    public URI signedUrl(String key, Duration ttl) {
        return URI.create("memory:" + URLEncoder.encode(key, StandardCharsets.UTF_8) + "?expiresIn=" + ttl.toSeconds());
    }

    @Override
    public void delete(List<String> keys) {
        keys.forEach(objects::remove);
    }

    /**
     * Reads an object, for the tests.
     *
     * @param key the object
     * @return the object, or empty
     */
    Optional<StoredObject> get(String key) {
        return Optional.ofNullable(objects.get(key));
    }

    /**
     * @return how many objects are stored
     */
    int size() {
        return objects.size();
    }
}
