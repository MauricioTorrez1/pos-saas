package io.github.mauriciotorrez1.pos.core.repairs.photos;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.context.properties.EnableConfigurationProperties;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

/** Picks the storage of the repair photos (ADR 0164): Supabase Storage, or memory for development and tests. */
@Configuration(proxyBeanMethods = false)
@EnableConfigurationProperties(PhotoStorageProperties.class)
class PhotoStorageConfiguration {

    private static final Logger LOG = LoggerFactory.getLogger(PhotoStorageConfiguration.class);

    @Bean
    PhotoStorage photoStorage(PhotoStorageProperties properties) {
        return switch (properties.storage()) {
            case "memory" -> {
                LOG.warn("Repair photos are kept in memory: use it only for development and tests");
                yield new InMemoryPhotoStorage();
            }
            case "supabase" -> {
                if (!properties.isConfigured()) {
                    LOG.info("SUPABASE_URL or SUPABASE_SECRET_KEY is empty: repair photos wait in the registers");
                }
                yield new SupabasePhotoStorage(properties);
            }
            default -> throw new IllegalStateException("core.repairs.photos.storage must be supabase or memory, not '"
                    + properties.storage() + "'");
        };
    }
}
