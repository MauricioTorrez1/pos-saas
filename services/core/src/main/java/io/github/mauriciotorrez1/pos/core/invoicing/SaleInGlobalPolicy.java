package io.github.mauriciotorrez1.pos.core.invoicing;

import java.util.Arrays;
import java.util.Optional;

/**
 * What a business does when a customer asks for the invoice of a sale that is already in a stamped global invoice
 * (ADR 0093). The SAT lets the customer have it, as long as the global is cancelled with motive 04 and issued again
 * without the sale (ADR 0080). A global that is still being stamped always refuses, whatever the policy.
 */
public enum SaleInGlobalPolicy {

    /** Nobody invoices it: the store tells the customer the sale went into the global. */
    REFUSE("refuse"),
    /** The panel invoices it and flags the global; the public portal sends the buyer to the store. The default. */
    STORE_ONLY("store_only"),
    /** The public portal also invoices it and flags the global. */
    ALLOW("allow");

    /** The policy of a business that never chose one: a person in the store sees every such case. */
    public static final SaleInGlobalPolicy DEFAULT = STORE_ONLY;

    private final String wireName;

    SaleInGlobalPolicy(String wireName) {
        this.wireName = wireName;
    }

    /**
     * Returns the name used in the database and in the API.
     *
     * @return the lowercase name, such as {@code store_only}
     */
    public String wireName() {
        return wireName;
    }

    /**
     * Reads a policy from its wire name.
     *
     * @param wireName the name as stored or sent, such as {@code allow}
     * @return the policy, or empty when the name is unknown
     */
    public static Optional<SaleInGlobalPolicy> fromWireName(String wireName) {
        return Arrays.stream(values()).filter(policy -> policy.wireName.equals(wireName)).findFirst();
    }

    /**
     * Tells whether an invoice may be issued from a channel for a sale already in a stamped global.
     *
     * @param channel who asks for the invoice
     * @return whether the invoice may be stamped
     */
    boolean allows(InvoiceChannel channel) {
        return switch (this) {
            case REFUSE -> false;
            case STORE_ONLY -> channel == InvoiceChannel.PANEL;
            case ALLOW -> true;
        };
    }
}
