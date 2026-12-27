package io.github.mauriciotorrez1.pos.core.integrations;

/**
 * The answer to creating a webhook endpoint or rotating its secret.
 *
 * @param webhook  the endpoint as listed
 * @param secret   the signing secret, shown only now; {@code null} when a creation was a repetition
 * @param replayed whether the endpoint already existed for that id
 */
public record IssuedWebhook(WebhookView webhook, String secret, boolean replayed) {
}
