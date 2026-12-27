package io.github.mauriciotorrez1.pos.core.tenancy;

/** What a plan counts (ADR 0156). Only the admin actions that add one of these are refused over the limit. */
public enum LimitedResource {

    /** Branches of the business. */
    BRANCHES("branches"),
    /** Registers not revoked, plus enrollment keys issued and not used yet. */
    REGISTERS("registers"),
    /** Active people of the business. */
    USERS("users"),
    /** Products of the catalog that were not deleted. */
    PRODUCTS("products");

    private final String key;

    LimitedResource(String key) {
        this.key = key;
    }

    /**
     * The key sent to the panel.
     *
     * @return the key, such as {@code registers}
     */
    public String key() {
        return key;
    }
}
