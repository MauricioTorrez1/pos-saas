package io.github.mauriciotorrez1.pos.core.identity.supabase;

import java.time.Duration;
import org.springframework.boot.context.properties.ConfigurationProperties;
import org.springframework.boot.context.properties.bind.DefaultValue;

/**
 * Settings of the Supabase Auth administration API (AUTH-05, ADR 0122). The secret key comes only from the
 * environment ({@code SUPABASE_SECRET_KEY}, from Secret Manager in production), never from a file, and without it
 * the core starts but cannot invite anyone.
 *
 * @param url            base of the project, such as {@code https://<ref>.supabase.co}; empty means not configured
 * @param secretKey      the secret key ({@code sb_secret_...}), or empty
 * @param connectTimeout how long to wait for the connection
 * @param readTimeout    how long to wait for the answer
 */
@ConfigurationProperties(prefix = "core.auth.supabase-admin")
public record SupabaseAdminProperties(
        String url,
        String secretKey,
        @DefaultValue("3s") Duration connectTimeout,
        @DefaultValue("10s") Duration readTimeout) {

    /**
     * Tells whether the client can call the administration API.
     *
     * @return {@code true} if there is an address and a secret key
     */
    public boolean isConfigured() {
        return url != null && !url.isBlank() && secretKey != null && !secretKey.isBlank();
    }

    @Override
    public String toString() {
        return "SupabaseAdminProperties[url=" + url + ", secretKey=" + (isConfigured() ? "***" : "<none>") + "]";
    }
}
