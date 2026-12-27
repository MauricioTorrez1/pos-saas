package io.github.mauriciotorrez1.pos.core.repairs.photos;

import java.time.Duration;
import org.springframework.boot.context.properties.ConfigurationProperties;
import org.springframework.boot.context.properties.bind.DefaultValue;

/**
 * Settings of the storage of the repair photos (F2-18, ADR 0164). The address and the key are the same Supabase ones the
 * invitations use ({@code SUPABASE_URL}, {@code SUPABASE_SECRET_KEY}), so there is no new secret.
 *
 * @param storage        {@code supabase} (the default) or {@code memory}, only for development and tests
 * @param url            base of the Supabase project, such as {@code https://<ref>.supabase.co}; empty means not configured
 * @param secretKey      the secret key of the project, or empty
 * @param bucket         the private bucket of this environment
 * @param connectTimeout how long to wait for the connection
 * @param readTimeout    how long to wait for the answer
 */
@ConfigurationProperties(prefix = "core.repairs.photos")
record PhotoStorageProperties(
        @DefaultValue("supabase") String storage,
        String url,
        String secretKey,
        @DefaultValue("repair-photos") String bucket,
        @DefaultValue("3s") Duration connectTimeout,
        @DefaultValue("20s") Duration readTimeout) {

    /**
     * Tells whether the Supabase storage can be called.
     *
     * @return {@code true} if there is an address and a secret key
     */
    boolean isConfigured() {
        return url != null && !url.isBlank() && secretKey != null && !secretKey.isBlank();
    }

    @Override
    public String toString() {
        return "PhotoStorageProperties[storage=" + storage + ", url=" + url + ", bucket=" + bucket + ", secretKey="
                + (isConfigured() ? "***" : "<none>") + "]";
    }
}
