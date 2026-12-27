package io.github.mauriciotorrez1.pos.core.integrations;

import java.util.Arrays;
import java.util.Optional;

/** What an API key may read (ADR 0157). A key holds one or more scopes; every public endpoint asks for exactly one. */
public enum ApiScope {

    /** The products of the catalog with their codes and prices. */
    CATALOG_READ("catalog:read"),
    /** The stock of each product, summed from the inventory ledger. */
    STOCK_READ("stock:read"),
    /** The completed sales with their lines and payments. */
    SALES_READ("sales:read");

    private final String id;

    ApiScope(String id) {
        this.id = id;
    }

    /**
     * Returns the stable name of the scope, the one stored and shown.
     *
     * @return the id, such as {@code catalog:read}
     */
    public String id() {
        return id;
    }

    /**
     * Finds a scope by its stable id.
     *
     * @param id the id, such as {@code stock:read}
     * @return the scope, or empty when no scope has that id
     */
    public static Optional<ApiScope> fromId(String id) {
        return Arrays.stream(values()).filter(scope -> scope.id.equals(id)).findFirst();
    }
}
