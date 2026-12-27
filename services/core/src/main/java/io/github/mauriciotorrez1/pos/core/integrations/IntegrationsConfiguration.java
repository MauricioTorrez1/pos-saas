package io.github.mauriciotorrez1.pos.core.integrations;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.context.properties.EnableConfigurationProperties;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

/** Wires the address policy, the cipher of the signing secrets and the HTTP transport of the webhooks (ADR 0157). */
@Configuration(proxyBeanMethods = false)
@EnableConfigurationProperties(WebhookProperties.class)
class IntegrationsConfiguration {

    @Bean
    WebhookUrlPolicy webhookUrlPolicy(WebhookProperties properties) {
        return properties.allowLocalTargets()
                ? new WebhookUrlPolicy(host -> java.util.List.of(java.net.InetAddress.getAllByName(host)), true)
                : WebhookUrlPolicy.strict();
    }

    @Bean
    SecretCipher webhookSecretCipher(WebhookProperties properties, @Value("${spring.datasource.password:}") String databasePassword) {
        return SecretCipher.of(properties.encryptionKey(), databasePassword);
    }

    @Bean
    WebhookTransport webhookTransport(WebhookUrlPolicy policy, WebhookProperties properties) {
        return new HttpWebhookTransport(policy, properties.connectTimeout(), properties.requestTimeout());
    }
}
