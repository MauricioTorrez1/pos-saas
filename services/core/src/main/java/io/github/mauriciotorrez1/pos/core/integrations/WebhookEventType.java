package io.github.mauriciotorrez1.pos.core.integrations;

import java.util.Arrays;
import java.util.Optional;

/** The events a webhook endpoint may subscribe to (ADR 0157). The database triggers of V57 write them. */
public enum WebhookEventType {

    /** A sale reached the core from a register. */
    SALE_COMPLETED("sale.completed"),
    /** The stock of a product changed by something that is not a sale: an adjustment, a waste or a receipt. */
    STOCK_CHANGED("stock.changed"),
    /** A product was created, changed (name, status, price or VAT) or deleted. */
    PRODUCT_UPDATED("product.updated");

    /** The type of the event the panel sends to check an endpoint; nobody subscribes to it. */
    public static final String TEST = "webhook.test";

    private final String id;

    WebhookEventType(String id) {
        this.id = id;
    }

    /**
     * Returns the stable name of the event, the {@code type} of its body.
     *
     * @return the id, such as {@code sale.completed}
     */
    public String id() {
        return id;
    }

    /**
     * Finds an event type by its stable id.
     *
     * @param id the id
     * @return the type, or empty when no subscribable event has that id
     */
    public static Optional<WebhookEventType> fromId(String id) {
        return Arrays.stream(values()).filter(type -> type.id.equals(id)).findFirst();
    }
}
