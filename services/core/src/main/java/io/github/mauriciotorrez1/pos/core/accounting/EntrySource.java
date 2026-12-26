package io.github.mauriciotorrez1.pos.core.accounting;

/** What made an entry (ADR 0150). An automatic origin has at most one entry. */
public enum EntrySource {

    /** A cash cut: the sales, returns, collections and drawer movements of its session. */
    CASH_CUT("cash_cut"),
    /** A correction or a redo of a cut. */
    CASH_CUT_REVISION("cash_cut_revision"),
    /** A payment on a customer's account recorded outside any cash session. */
    ACCOUNT_PAYMENT("account_payment"),
    /** Goods received from a supplier. */
    PURCHASE_RECEIPT("purchase_receipt"),
    /** A payment to a supplier. */
    SUPPLIER_PAYMENT("supplier_payment"),
    /** Typed by the owner. */
    MANUAL("manual"),
    /** The reversal of another entry. */
    REVERSAL("reversal");

    private final String code;

    EntrySource(String code) {
        this.code = code;
    }

    /**
     * Returns the value stored in {@code journal_entry.source_type}.
     *
     * @return the lowercase code
     */
    public String code() {
        return code;
    }

    /**
     * Reads a stored source.
     *
     * @param code the value of {@code journal_entry.source_type}
     * @return the source
     * @throws IllegalArgumentException if the code is unknown
     */
    public static EntrySource fromCode(String code) {
        for (EntrySource source : values()) {
            if (source.code.equals(code)) {
                return source;
            }
        }
        throw new IllegalArgumentException("Unknown entry source " + code);
    }
}
