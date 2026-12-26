package io.github.mauriciotorrez1.pos.core.accounting;

/**
 * The VAT treatment of a sold line, which picks its sales and returns accounts (ADR 0023, ADR 0150).
 */
enum RateGroup {

    /** 16 %, and any other positive rate the register may send. */
    GENERAL(SystemAccount.SALES_16, SystemAccount.RETURNS_16, "16 %"),
    /** 8 % of the northern border region. */
    BORDER(SystemAccount.SALES_8, SystemAccount.RETURNS_8, "8 %"),
    /** 0 %. */
    ZERO(SystemAccount.SALES_0, SystemAccount.RETURNS_0, "0 %"),
    /** Exempt. */
    EXEMPT(SystemAccount.SALES_EXEMPT, SystemAccount.RETURNS_EXEMPT, "exentas");

    private static final int BORDER_RATE_BP = 800;

    private final SystemAccount sales;
    private final SystemAccount returns;
    private final String label;

    RateGroup(SystemAccount sales, SystemAccount returns, String label) {
        this.sales = sales;
        this.returns = returns;
        this.label = label;
    }

    /**
     * Classifies a line by what the register stored.
     *
     * @param taxFactor {@code rate} or {@code exempt}
     * @param rateBp    the rate in basis points, such as 1600
     * @return the group
     */
    static RateGroup of(String taxFactor, int rateBp) {
        if ("exempt".equals(taxFactor)) {
            return EXEMPT;
        }
        if (rateBp == 0) {
            return ZERO;
        }
        return rateBp == BORDER_RATE_BP ? BORDER : GENERAL;
    }

    SystemAccount sales() {
        return sales;
    }

    SystemAccount returns() {
        return returns;
    }

    String label() {
        return label;
    }
}
