package io.github.mauriciotorrez1.pos.core.identity.supabase;

import io.github.mauriciotorrez1.pos.core.identity.IdentityProviderAdmin;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.context.properties.EnableConfigurationProperties;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

/** Registers the client of the Supabase administration API. Without its key the core starts and invitations answer 503. */
@Configuration(proxyBeanMethods = false)
@EnableConfigurationProperties(SupabaseAdminProperties.class)
class SupabaseAdminConfiguration {

    private static final Logger LOG = LoggerFactory.getLogger(SupabaseAdminConfiguration.class);

    @Bean
    IdentityProviderAdmin identityProviderAdmin(SupabaseAdminProperties properties) {
        if (!properties.isConfigured()) {
            LOG.info("SUPABASE_URL or SUPABASE_SECRET_KEY is empty: the panel cannot invite users");
        }
        return new SupabaseAdminClient(properties);
    }
}
