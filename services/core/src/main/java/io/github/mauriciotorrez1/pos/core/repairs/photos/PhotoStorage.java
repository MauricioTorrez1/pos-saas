package io.github.mauriciotorrez1.pos.core.repairs.photos;

import java.net.URI;
import java.time.Duration;
import java.util.List;

/**
 * Where the files of the repair photos live, outside the database (F2-18, ADR 0164). The bucket is private: a photo is only
 * read through an address that this storage signs for a short time.
 */
interface PhotoStorage {

    /**
     * Stores a file, replacing an object with the same key, so a retry after a failure in the middle is safe.
     *
     * @param key         {@code {tenantId}/{orderId}/{photoId}.{ext}}
     * @param bytes       the file, already checked and cleaned
     * @param contentType its media type
     * @throws PhotoStorageUnavailableException if the storage is not configured or did not answer
     */
    void put(String key, byte[] bytes, String contentType);

    /**
     * Signs an address that reads one object for a short time.
     *
     * @param key the object
     * @param ttl how long the address works
     * @return the address
     * @throws PhotoStorageUnavailableException if the storage is not configured or did not answer
     */
    URI signedUrl(String key, Duration ttl);

    /**
     * Removes objects for good. A key that is not there is fine, so a retry after a failure in the middle is safe.
     *
     * @param keys the objects; an empty list calls nobody
     * @throws PhotoStorageUnavailableException if the storage is not configured or did not answer
     */
    void delete(List<String> keys);
}
