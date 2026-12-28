package io.github.mauriciotorrez1.pos.security;

import static io.github.mauriciotorrez1.pos.security.EndpointRule.apiKey;
import static io.github.mauriciotorrez1.pos.security.EndpointRule.authenticated;
import static io.github.mauriciotorrez1.pos.security.EndpointRule.device;
import static io.github.mauriciotorrez1.pos.security.EndpointRule.open;
import static io.github.mauriciotorrez1.pos.security.EndpointRule.requires;
import static org.springframework.http.HttpMethod.DELETE;
import static org.springframework.http.HttpMethod.GET;
import static org.springframework.http.HttpMethod.PATCH;
import static org.springframework.http.HttpMethod.POST;
import static org.springframework.http.HttpMethod.PUT;

import io.github.mauriciotorrez1.pos.core.integrations.ApiScope;
import java.util.List;

/**
 * The endpoint table of the API (ADR 0042). Endpoints of later tasks are listed here before they
 * exist, so the business can review who may call them; until the code arrives they answer 404 to
 * whoever is allowed and 403 to whoever is not. {@code docs/permisos.md} shows this table.
 */
public final class EndpointPermissions {

    /** Every rule of the API, in the order the documentation shows them. */
    public static final List<EndpointRule> RULES = List.of(
            authenticated(GET, "/me"),
            // A register uses the sync endpoints with its device credential, never with a person's token (ADR 0054).
            device(POST, "/sync/push"),
            device(GET, "/sync/pull"),
            device(GET, "/sync/branch-pull"),
            // The modules, tables and kitchen stations a register reads whole (F4-19, ADR 0158).
            device(GET, "/sync/business-setup"),
            // A register claims a coupon before charging and gives the claim back (F3-15, ADR 0153).
            device(POST, "/coupons/redemptions"),
            device(DELETE, "/coupons/redemptions/{id}"),
            requires(GET, "/users", Permission.USER_READ),
            requires(POST, "/users/invitations", Permission.USER_INVITE),
            requires(PUT, "/users/{id}/role", Permission.USER_ROLE_CHANGE),
            requires(POST, "/users/{id}/deactivate", Permission.USER_DEACTIVATE),
            // The custom roles of the business (F4-07, ADR 0142): only the owner shapes what others may do.
            requires(GET, "/roles", Permission.ROLE_MANAGE),
            requires(POST, "/roles", Permission.ROLE_MANAGE),
            requires(PUT, "/roles/{id}", Permission.ROLE_MANAGE),
            requires(DELETE, "/roles/{id}", Permission.ROLE_MANAGE),
            requires(PUT, "/users/{id}/pin", Permission.PIN_SET),
            requires(POST, "/users/{id}/pin/verify", Permission.PIN_VERIFY),
            requires(POST, "/registers/enrollment-codes", Permission.REGISTER_ENROLLMENT_CODE_ISSUE),
            requires(POST, "/registers/{id}/revoke", Permission.REGISTER_REVOKE),
            // The enrollment code is the credential: it works once and expires (ADR 0043).
            open(POST, "/registers/enroll"),
            // Branches split the stock and the cuts of the business (F4-05, ADR 0151): only the owner shapes them.
            requires(GET, "/branches", Permission.REPORT_VIEW),
            requires(POST, "/branches", Permission.BRANCH_MANAGE),
            requires(PUT, "/branches/{id}", Permission.BRANCH_MANAGE),
            requires(GET, "/branches/stock", Permission.REPORT_VIEW),
            requires(GET, "/branches/summary", Permission.REPORT_VIEW),
            // The setup wizard and the plan of the business (F4-02, F4-03, ADR 0156): only the owner.
            requires(GET, "/setup", Permission.BUSINESS_SETUP),
            requires(PUT, "/setup", Permission.BUSINESS_SETUP),
            requires(GET, "/plan", Permission.BUSINESS_SETUP),
            requires(GET, "/transfers", Permission.REPORT_VIEW),
            requires(GET, "/transfers/{id}", Permission.REPORT_VIEW),
            // The modules of the business and its tables and stations (F4-19, F4-21, ADR 0158): only the owner shapes them.
            requires(GET, "/business/modules", Permission.REPORT_VIEW),
            requires(GET, "/business/modules/available", Permission.REPORT_VIEW),
            requires(PUT, "/business/modules/{module}", Permission.MODULE_MANAGE),
            requires(GET, "/dining/tables", Permission.REPORT_VIEW),
            requires(POST, "/dining/tables", Permission.MODULE_MANAGE),
            requires(PUT, "/dining/tables/{id}", Permission.MODULE_MANAGE),
            requires(GET, "/dining/stations", Permission.REPORT_VIEW),
            requires(POST, "/dining/stations", Permission.MODULE_MANAGE),
            requires(PUT, "/dining/stations/{id}", Permission.MODULE_MANAGE),
            // The sales with a prescription carry the data of the doctors: only the owner reads them.
            requires(GET, "/reports/controlled-sales", Permission.CONTROLLED_SALE_VIEW),
            requires(GET, "/products", Permission.PRODUCT_READ),
            requires(POST, "/products", Permission.PRODUCT_WRITE),
            requires(GET, "/products/{id}", Permission.PRODUCT_READ),
            requires(PATCH, "/products/{id}", Permission.PRODUCT_WRITE),
            requires(DELETE, "/products/{id}", Permission.PRODUCT_WRITE),
            requires(PATCH, "/products/{id}/price", Permission.PRICE_CHANGE),
            // The options of a product carry prices, so only who changes prices saves them (ADR 0152).
            requires(GET, "/products/{id}/composition", Permission.PRODUCT_READ),
            requires(PUT, "/products/{id}/composition", Permission.PRICE_CHANGE),
            requires(POST, "/imports/catalog", Permission.CATALOG_IMPORT),
            requires(POST, "/imports/catalog/workbook", Permission.CATALOG_IMPORT),
            requires(POST, "/imports/catalog/workbook/sheets", Permission.CATALOG_IMPORT),
            requires(POST, "/price-changes", Permission.PRICE_CHANGE),
            requires(POST, "/labels", Permission.PRODUCT_READ),
            requires(GET, "/discrepancies", Permission.DISCREPANCY_VIEW),
            requires(GET, "/discrepancies/{id}", Permission.DISCREPANCY_VIEW),
            requires(POST, "/discrepancies/{id}/resolution", Permission.DISCREPANCY_RESOLVE),
            requires(GET, "/quarantine", Permission.DISCREPANCY_VIEW),
            requires(GET, "/quarantine/{id}", Permission.DISCREPANCY_VIEW),
            requires(POST, "/quarantine/{id}/resolution", Permission.DISCREPANCY_RESOLVE),
            requires(GET, "/invoices", Permission.INVOICE_ISSUE),
            requires(POST, "/invoices", Permission.INVOICE_ISSUE),
            requires(GET, "/invoices/global", Permission.INVOICE_ISSUE),
            requires(GET, "/invoices/global/preview", Permission.INVOICE_ISSUE),
            requires(POST, "/invoices/global", Permission.INVOICE_ISSUE),
            requires(POST, "/invoices/{id}/cancel", Permission.INVOICE_CANCEL),
            requires(POST, "/invoices/{id}/cancellation-refresh", Permission.INVOICE_CANCEL),
            requires(POST, "/invoices/global/{id}/cancel", Permission.INVOICE_CANCEL),
            requires(POST, "/invoices/global/{id}/cancellation-refresh", Permission.INVOICE_CANCEL),
            requires(GET, "/invoices/credit-notes", Permission.INVOICE_ISSUE),
            requires(GET, "/invoices/credit-notes/candidates", Permission.INVOICE_ISSUE),
            requires(POST, "/invoices/credit-notes", Permission.INVOICE_ISSUE),
            requires(GET, "/invoices/payments", Permission.INVOICE_ISSUE),
            requires(POST, "/invoices/{id}/payments", Permission.INVOICE_ISSUE),
            requires(POST, "/invoices/payments/{id}/cancel", Permission.INVOICE_CANCEL),
            requires(POST, "/invoices/payments/{id}/cancellation-refresh", Permission.INVOICE_CANCEL),
            requires(GET, "/invoices/settings", Permission.INVOICE_ISSUE),
            requires(PUT, "/invoices/settings", Permission.INVOICE_SETTINGS),
            // The self-invoicing portal (ADR 0091): no session; a solved bot challenge plus the code and total of a ticket.
            open(GET, "/public/self-invoice/challenge"),
            open(POST, "/public/self-invoice/lookup"),
            open(POST, "/public/self-invoice"),
            open(GET, "/public/self-invoice/files/{kind}"),
            // The photos of a repair (F2-18, ADR 0164): the register uploads them; the owner and the manager read them
            // through addresses signed for five minutes. The public status page never shows them.
            device(PUT, "/repairs/{orderId}/photos/{photoId}"),
            requires(GET, "/repairs/{orderId}/photos", Permission.REPAIR_PHOTO_VIEW),
            // The repair orders in the panel (ADR 0167): the owner and the manager list them and read one.
            requires(GET, "/repairs", Permission.REPAIR_READ),
            requires(GET, "/repairs/{orderId}", Permission.REPAIR_READ),
            // The status page of a repair (ADR 0137): no session; a solved bot challenge plus the folio and the phone.
            open(GET, "/public/repair-status/challenge"),
            open(POST, "/public/repair-status/lookup"),
            // The self-service sign-up (ADR 0156): no session; a solved bot challenge, and the core limits how many.
            open(GET, "/public/signup/challenge"),
            open(POST, "/public/signup"),
            // The public storefront (ADR 0155): no session, read only, a narrow read model, limited and cached.
            open(GET, "/public/storefronts"),
            open(GET, "/public/storefronts/{slug}"),
            open(GET, "/public/storefronts/{slug}/products"),
            open(GET, "/public/storefronts/{slug}/products/{id}"),
            open(GET, "/public/storefronts/{slug}/sitemap"),
            // The checkout of the storefront (ADR 0162): a bot challenge, an Idempotency-Key and limits per storefront.
            open(GET, "/public/storefronts/{slug}/checkout"),
            open(GET, "/public/storefronts/{slug}/orders/challenge"),
            open(POST, "/public/storefronts/{slug}/orders"),
            open(GET, "/public/storefronts/{slug}/orders/{id}"),
            // Turning the storefront on publishes the business on the internet, so only the owner decides it.
            requires(GET, "/storefront/settings", Permission.STOREFRONT_MANAGE),
            requires(PUT, "/storefront/settings", Permission.STOREFRONT_MANAGE),
            requires(GET, "/storefront/products", Permission.STOREFRONT_MANAGE),
            requires(PUT, "/storefront/products/{id}", Permission.STOREFRONT_MANAGE),
            requires(DELETE, "/storefront/products/{id}", Permission.STOREFRONT_MANAGE),
            // The web orders carry the buyers' contact data, so they stay with the owner of the storefront (ADR 0162).
            requires(GET, "/storefront/order-settings", Permission.STOREFRONT_MANAGE),
            requires(PUT, "/storefront/order-settings", Permission.STOREFRONT_MANAGE),
            requires(GET, "/storefront/orders", Permission.STOREFRONT_MANAGE),
            requires(GET, "/storefront/orders/{id}", Permission.STOREFRONT_MANAGE),
            requires(GET, "/storefront/orders/{id}/sale", Permission.STOREFRONT_MANAGE),
            requires(POST, "/storefront/orders/{id}/cancel", Permission.STOREFRONT_MANAGE),
            requires(GET, "/reports/sales", Permission.REPORT_VIEW),
            requires(GET, "/reports/fiscal-pending", Permission.REPORT_VIEW),
            requires(GET, "/pricing/settings", Permission.PRICING_SETTINGS),
            requires(PUT, "/pricing/settings", Permission.PRICING_SETTINGS),
            requires(GET, "/promotions/rules", Permission.PROMOTION_MANAGE),
            requires(POST, "/promotions/rules", Permission.PROMOTION_MANAGE),
            requires(PUT, "/promotions/rules/{id}", Permission.PROMOTION_MANAGE),
            requires(DELETE, "/promotions/rules/{id}", Permission.PROMOTION_MANAGE),
            requires(GET, "/promotions/combos/quote", Permission.PROMOTION_MANAGE),
            requires(GET, "/promotions/combos/decisions", Permission.PROMOTION_MANAGE),
            requires(POST, "/promotions/combos/approvals", Permission.PROMOTION_MANAGE),
            requires(POST, "/promotions/combos/dismissals", Permission.PROMOTION_MANAGE),
            requires(GET, "/fraud-alerts", Permission.FRAUD_ALERT_MANAGE),
            requires(GET, "/fraud-alerts/settings", Permission.FRAUD_ALERT_MANAGE),
            requires(PUT, "/fraud-alerts/settings", Permission.FRAUD_ALERT_MANAGE),
            requires(POST, "/fraud-alerts/evaluate", Permission.FRAUD_ALERT_MANAGE),
            requires(GET, "/fraud-alerts/{id}", Permission.FRAUD_ALERT_MANAGE),
            requires(POST, "/fraud-alerts/{id}/acknowledge", Permission.FRAUD_ALERT_MANAGE),
            requires(POST, "/fraud-alerts/{id}/dismiss", Permission.FRAUD_ALERT_MANAGE),
            requires(GET, "/accounting/accounts", Permission.ACCOUNTING_MANAGE),
            requires(POST, "/accounting/accounts", Permission.ACCOUNTING_MANAGE),
            requires(PUT, "/accounting/accounts/{id}", Permission.ACCOUNTING_MANAGE),
            requires(GET, "/accounting/sat-codes", Permission.ACCOUNTING_MANAGE),
            requires(GET, "/accounting/entries", Permission.ACCOUNTING_MANAGE),
            requires(POST, "/accounting/entries", Permission.ACCOUNTING_MANAGE),
            requires(POST, "/accounting/entries/generate", Permission.ACCOUNTING_MANAGE),
            requires(GET, "/accounting/entries/{id}", Permission.ACCOUNTING_MANAGE),
            requires(POST, "/accounting/entries/{id}/reverse", Permission.ACCOUNTING_MANAGE),
            requires(GET, "/accounting/trial-balance", Permission.ACCOUNTING_MANAGE),
            requires(GET, "/accounting/income-statement", Permission.ACCOUNTING_MANAGE),
            requires(GET, "/accounting/vat-summary", Permission.ACCOUNTING_MANAGE),
            requires(GET, "/accounting/settings", Permission.ACCOUNTING_MANAGE),
            requires(PUT, "/accounting/settings", Permission.ACCOUNTING_MANAGE),
            requires(GET, "/accounting/export/entries.csv", Permission.ACCOUNTING_MANAGE),
            requires(GET, "/accounting/export/trial-balance.csv", Permission.ACCOUNTING_MANAGE),
            requires(GET, "/accounting/export/vat-summary.csv", Permission.ACCOUNTING_MANAGE),
            requires(GET, "/accounting/export/catalog.xml", Permission.ACCOUNTING_MANAGE),
            requires(GET, "/accounting/export/trial-balance.xml", Permission.ACCOUNTING_MANAGE),
            requires(GET, "/promotions/discrepancies", Permission.PROMOTION_MANAGE),
            requires(POST, "/promotions/discrepancies/{id}/review", Permission.PROMOTION_MANAGE),
            requires(GET, "/coupons", Permission.PROMOTION_MANAGE),
            requires(POST, "/coupons", Permission.PROMOTION_MANAGE),
            requires(PUT, "/coupons/{id}", Permission.PROMOTION_MANAGE),
            requires(DELETE, "/coupons/{id}", Permission.PROMOTION_MANAGE),
            requires(GET, "/customers", Permission.CUSTOMER_READ),
            requires(POST, "/customers", Permission.CUSTOMER_WRITE),
            requires(GET, "/customers/{id}", Permission.CUSTOMER_PRIVATE_READ),
            requires(PATCH, "/customers/{id}", Permission.CUSTOMER_WRITE),
            requires(POST, "/customers/{id}/erase", Permission.CUSTOMER_ERASE),
            requires(GET, "/customers/{id}/history", Permission.CUSTOMER_PRIVATE_READ),
            requires(PUT, "/customers/{id}/credit-limit", Permission.CUSTOMER_CREDIT),
            requires(GET, "/customers/{id}/statement", Permission.RECEIVABLES_READ),
            requires(GET, "/receivables/aging", Permission.RECEIVABLES_READ),
            // The API keys and webhooks hand data of the whole business to other programs (F4-10, F4-11, ADR 0157).
            requires(GET, "/api-keys", Permission.INTEGRATION_MANAGE),
            requires(POST, "/api-keys", Permission.INTEGRATION_MANAGE),
            requires(POST, "/api-keys/{id}/revoke", Permission.INTEGRATION_MANAGE),
            requires(GET, "/webhooks", Permission.INTEGRATION_MANAGE),
            requires(POST, "/webhooks", Permission.INTEGRATION_MANAGE),
            requires(PUT, "/webhooks/{id}", Permission.INTEGRATION_MANAGE),
            requires(DELETE, "/webhooks/{id}", Permission.INTEGRATION_MANAGE),
            requires(POST, "/webhooks/{id}/rotate-secret", Permission.INTEGRATION_MANAGE),
            requires(POST, "/webhooks/{id}/test", Permission.INTEGRATION_MANAGE),
            requires(GET, "/webhooks/{id}/deliveries", Permission.INTEGRATION_MANAGE),
            // The public API, version 1: read only, with an API key of the business and its scope. Its contract is open.
            open(GET, "/api/v1/openapi.yaml"),
            apiKey(GET, "/api/v1/products", ApiScope.CATALOG_READ),
            apiKey(GET, "/api/v1/products/{id}", ApiScope.CATALOG_READ),
            apiKey(GET, "/api/v1/stock", ApiScope.STOCK_READ),
            apiKey(GET, "/api/v1/sales", ApiScope.SALES_READ),
            apiKey(GET, "/api/v1/sales/{id}", ApiScope.SALES_READ));

    private EndpointPermissions() {
    }
}
