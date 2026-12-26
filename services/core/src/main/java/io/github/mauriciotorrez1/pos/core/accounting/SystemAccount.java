package io.github.mauriciotorrez1.pos.core.accounting;

/**
 * The accounts the automatic entries post to, seeded in every business the first time it uses accounting (ADR 0150).
 * The account number is the grouping code, which is the easiest for the accountant to read, except where two accounts
 * share a code.
 */
public enum SystemAccount {

    /** Cash of the sales, returns, collections, withdrawals and differences of a cut. */
    CASH("cash", "101.01", "101.01", "Caja y efectivo"),
    /** Transfers and cards. */
    BANK("bank", "102.01", "102.01", "Bancos nacionales"),
    /** Sales on the customer's account and their collections. */
    CUSTOMERS("customers", "105.01", "105.01", "Clientes nacionales"),
    /** Money that entered or left the drawer without saying what for. */
    CASH_CLEARING("cash_clearing", "107.05", "107.05", "Movimientos de caja por aclarar"),
    /** Cost of what was sold and bought. */
    INVENTORY("inventory", "115.01", "115.01", "Inventario"),
    /** VAT of paid purchases. */
    VAT_CREDITABLE_PAID("vat_creditable_paid", "118.01", "118.01", "IVA acreditable pagado"),
    /** VAT of purchases not paid yet. */
    VAT_CREDITABLE_PENDING("vat_creditable_pending", "119.01", "119.01", "IVA pendiente de pago"),
    /** Received purchases and their payments. */
    SUPPLIERS("suppliers", "201.01", "201.01", "Proveedores nacionales"),
    /** Sales paid with a layaway. */
    CUSTOMER_ADVANCES("customer_advances", "206.01", "206.01", "Anticipo de cliente nacional"),
    /** VAT of what was collected. */
    VAT_COLLECTED("vat_collected", "208.01", "208.01", "IVA trasladado cobrado"),
    /** VAT of sales on the customer's account. */
    VAT_UNCOLLECTED("vat_uncollected", "209.01", "209.01", "IVA trasladado no cobrado"),
    /** Base of the lines at the general rate. */
    SALES_16("sales_16", "401.01", "401.01", "Ventas gravadas a la tasa general (16 %)"),
    /** Base of the lines at 0 %. */
    SALES_0("sales_0", "401.04", "401.04", "Ventas gravadas al 0 %"),
    /** Base of the exempt lines. */
    SALES_EXEMPT("sales_exempt", "401.07", "401.07", "Ventas exentas"),
    /** Base of the lines at the 8 % of the northern border region. */
    SALES_8("sales_8", "401.39", "401.39", "Ventas en zona fronteriza norte (8 %)"),
    /** Base returned at the general rate. */
    RETURNS_16("returns_16", "402.01", "402.01", "Devoluciones sobre ventas a la tasa general (16 %)"),
    /** Base returned at 0 %. */
    RETURNS_0("returns_0", "402.02", "402.02", "Devoluciones sobre ventas al 0 %"),
    /** Base returned of exempt lines. */
    RETURNS_EXEMPT("returns_exempt", "402.03", "402.03", "Devoluciones sobre ventas exentas"),
    /** Base returned at the 8 % of the northern border region. */
    RETURNS_8("returns_8", "402.05", "402.05", "Devoluciones sobre ventas en zona fronteriza norte (8 %)"),
    /** The part of a sale paid with loyalty points. It shares 402.01 with the returns, so it has its own number. */
    LOYALTY_POINTS("loyalty_points", "402.90", "402.01", "Bonificaciones por puntos de lealtad"),
    /** Average cost of what was sold. */
    COST_OF_SALES("cost_of_sales", "501.01", "501.01", "Costo de venta"),
    /** Only for manual entries. */
    GENERAL_EXPENSES("general_expenses", "601.84", "601.84", "Otros gastos generales"),
    /** Only for manual entries. */
    BANK_FEES("bank_fees", "701.10", "701.10", "Comisiones bancarias"),
    /** A cut short of what was expected. */
    CASH_SHORTAGE("cash_shortage", "703.21", "703.21", "Faltantes de caja"),
    /** A cut over what was expected. */
    CASH_OVERAGE("cash_overage", "704.23", "704.23", "Sobrantes de caja");

    private final String key;
    private final String number;
    private final String satCode;
    private final String accountName;

    SystemAccount(String key, String number, String satCode, String accountName) {
        this.key = key;
        this.number = number;
        this.satCode = satCode;
        this.accountName = accountName;
    }

    /**
     * Returns the value stored in {@code ledger_account.system_key}.
     *
     * @return the lowercase key
     */
    public String key() {
        return key;
    }

    /**
     * Returns the account number it is seeded with.
     *
     * @return the number, such as {@code 101.01}
     */
    public String number() {
        return number;
    }

    /**
     * Returns its grouping code.
     *
     * @return the level 2 code, such as {@code 101.01}
     */
    public String satCode() {
        return satCode;
    }

    /**
     * Returns the name it is seeded with; the owner may rename it later.
     *
     * @return the name in Spanish
     */
    public String accountName() {
        return accountName;
    }
}
