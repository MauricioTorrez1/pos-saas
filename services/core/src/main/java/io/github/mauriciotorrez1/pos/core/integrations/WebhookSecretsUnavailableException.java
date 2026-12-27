package io.github.mauriciotorrez1.pos.core.integrations;

/** This deployment has no key to encrypt the signing secrets, so webhooks cannot be created or sent; the core answers 503. */
public class WebhookSecretsUnavailableException extends RuntimeException {

    private static final long serialVersionUID = 1L;

    /** Creates the exception. */
    public WebhookSecretsUnavailableException() {
        super("Webhooks need webhooks.encryption-key or the database password of the core");
    }
}
