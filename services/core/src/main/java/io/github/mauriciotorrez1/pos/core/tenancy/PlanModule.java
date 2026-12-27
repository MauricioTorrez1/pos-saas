package io.github.mauriciotorrez1.pos.core.tenancy;

import java.util.Arrays;
import java.util.Optional;

/**
 * A part of the system a plan can turn on (ADR 0156). Selling, the stock ledger, cash cuts and the sync are not modules:
 * every business always has them.
 */
public enum PlanModule {

    /** Recipes, ingredients and modifier groups (ADR 0152). */
    RECIPES("recipes"),
    /** Lots, expiry dates and serial numbers (ADR 0148). */
    TRACEABILITY("traceability"),
    /** Purchase orders and receipts from suppliers. */
    PURCHASING("purchasing"),
    /** CFDI invoices, the global invoice and self-invoicing. */
    INVOICING("invoicing"),
    /** Promotions, combos and coupons. */
    PROMOTIONS("promotions"),
    /** Repair orders and their public status page. */
    REPAIRS("repairs"),
    /** The journal, the trial balance and the VAT report (ADR 0150). */
    ACCOUNTING("accounting"),
    /** Tables and kitchen tickets (F4-19, ADR 0158). The owner turns it on in «Módulos» (ADR 0160). */
    DINING("dining"),
    /** The report of sales with a prescription (F4-21, ADR 0158). The prescription rule works on every plan. */
    PHARMACY("pharmacy");

    private final String key;

    PlanModule(String key) {
        this.key = key;
    }

    /**
     * The key stored in {@code tenant_setup.modules} and sent to the panel.
     *
     * @return the key, such as {@code recipes}
     */
    public String key() {
        return key;
    }

    /**
     * Finds the module of a key.
     *
     * @param key the key, such as {@code recipes}
     * @return the module, or empty for an unknown key
     */
    public static Optional<PlanModule> fromKey(String key) {
        return Arrays.stream(values()).filter(module -> module.key.equals(key)).findFirst();
    }
}
