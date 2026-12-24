package io.github.mauriciotorrez1.pos.security;

import io.github.mauriciotorrez1.pos.core.identity.Role;
import java.util.Arrays;
import java.util.EnumSet;
import java.util.Set;

/**
 * One thing a user may be allowed to do. Each permission lists the roles that hold it, so this
 * enum is the whole role-to-permission matrix (ADR 0042). The business reviews the same matrix in
 * {@code docs/permisos.md}, which a test keeps in step with this code.
 */
public enum Permission {

    /** See products, their codes and their prices. */
    PRODUCT_READ("product.read", Role.OWNER, Role.MANAGER, Role.CASHIER),
    /** Create and edit products (not their price). */
    PRODUCT_WRITE("product.write", Role.OWNER, Role.MANAGER),
    /** Change a price, one by one or in bulk (RF-008). */
    PRICE_CHANGE("price.change", Role.OWNER),
    /** Load the catalog from a file. */
    CATALOG_IMPORT("catalog.import", Role.OWNER, Role.MANAGER),
    /** Review the differences between the registers and the core, and the operations kept in quarantine. */
    DISCREPANCY_VIEW("discrepancy.view", Role.OWNER, Role.MANAGER),
    /** Resolve them: apply, correct or reject, for good (E1-19). The cashier whose sale is under review does not decide it. */
    DISCREPANCY_RESOLVE("discrepancy.resolve", Role.OWNER, Role.MANAGER),
    /** Issue an invoice. */
    INVOICE_ISSUE("invoice.issue", Role.OWNER, Role.MANAGER),
    /** Cancel an invoice before the tax authority. */
    INVOICE_CANCEL("invoice.cancel", Role.OWNER),
    /** Change the invoicing settings of the business, which decide a fiscal rule (ADR 0093). */
    INVOICE_SETTINGS("invoice.settings", Role.OWNER),
    /** Read and change the pricing settings of the business, such as the minimum margin of combos (ADR 0136). */
    PRICING_SETTINGS("pricing.settings", Role.OWNER),
    /** See, create, change and remove the promotion rules, which change what every register charges (ADR 0141). */
    PROMOTION_MANAGE("promotion.manage", Role.OWNER),
    /** See the sales reports. */
    REPORT_VIEW("report.view", Role.OWNER, Role.MANAGER),
    /** Change the role of a user. */
    USER_ROLE_CHANGE("user.role.change", Role.OWNER),
    /** See the people of the business and whether they have a panel account (AUTH-05). */
    USER_READ("user.read", Role.OWNER),
    /** Invite a person to the panel, with a role (AUTH-05). */
    USER_INVITE("user.invite", Role.OWNER),
    /** Deactivate a person and delete its panel account (AUTH-05). */
    USER_DEACTIVATE("user.deactivate", Role.OWNER),
    /** Set the PIN of a user (a manager only for cashiers and itself). */
    PIN_SET("pin.set", Role.OWNER, Role.MANAGER),
    /** Check a PIN (a cashier only its own). */
    PIN_VERIFY("pin.verify", Role.OWNER, Role.MANAGER, Role.CASHIER),
    /** Issue the one-time code that enrolls a register. */
    REGISTER_ENROLLMENT_CODE_ISSUE("register.enrollment.issue", Role.OWNER, Role.MANAGER),
    /** Revoke the device credential of a register, so it stops sending. */
    REGISTER_REVOKE("register.revoke", Role.OWNER, Role.MANAGER),
    /** Search the customers by name or phone, without their e-mail or fiscal data (F2-04). */
    CUSTOMER_READ("customer.read", Role.OWNER, Role.MANAGER, Role.CASHIER),
    /** Create and change customers. */
    CUSTOMER_WRITE("customer.write", Role.OWNER, Role.MANAGER),
    /** Read the whole customer, with its e-mail, fiscal data and history (F2-05). */
    CUSTOMER_PRIVATE_READ("customer.private.read", Role.OWNER, Role.MANAGER),
    /** Erase the personal data of a customer who asked for it (LFPDPPP). It cannot be undone. */
    CUSTOMER_ERASE("customer.erase", Role.OWNER),
    /** Set what a customer may owe on credit (F2-09, ADR 0097). */
    CUSTOMER_CREDIT("customer.credit", Role.OWNER),
    /** Read the aging of balances and the statement of a customer (F2-10). */
    RECEIVABLES_READ("receivables.read", Role.OWNER, Role.MANAGER);

    private final String id;
    private final Set<Role> roles;

    Permission(String id, Role first, Role... others) {
        this.id = id;
        this.roles = EnumSet.of(first, others);
    }

    /**
     * Returns the stable name of the permission, which is also its authority in Spring Security.
     *
     * @return the lowercase id with dots, such as {@code price.change}
     */
    public String id() {
        return id;
    }

    /**
     * Tells whether a role holds this permission.
     *
     * @param role the role to check
     * @return {@code true} if the role is allowed
     */
    public boolean grantedTo(Role role) {
        return roles.contains(role);
    }

    /**
     * Lists the permissions of a role.
     *
     * @param role the role to look up
     * @return the permissions the role holds
     */
    public static Set<Permission> of(Role role) {
        Set<Permission> held = EnumSet.noneOf(Permission.class);
        Arrays.stream(values()).filter(permission -> permission.grantedTo(role)).forEach(held::add);
        return held;
    }
}
