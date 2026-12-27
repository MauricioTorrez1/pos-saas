package io.github.mauriciotorrez1.pos.core.storefront;

/**
 * What the public storefront says about the stock of a product (F3-02, ADR 0155). The web never shows the number: it
 * keeps back a safety margin, because a register may already have sold the last pieces without internet, and says only
 * one of three words.
 */
public enum WebAvailability {

    /** More than the "few left" threshold remains after the margin. */
    IN_STOCK("in_stock"),
    /** Something remains after the margin, but no more than the threshold. */
    LOW_STOCK("low_stock"),
    /** Nothing remains after the margin. */
    OUT_OF_STOCK("out_of_stock");

    private final String code;

    WebAvailability(String code) {
        this.code = code;
    }

    /**
     * Returns the state as the API writes it.
     *
     * @return {@code in_stock}, {@code low_stock} or {@code out_of_stock}
     */
    public String code() {
        return code;
    }

    /**
     * Decides the state of a product from the ledger.
     *
     * @param onHandMilli the stock on hand in the whole business, in thousandths; negative when the ledger owes pieces
     * @param safetyMarginMilli what the web keeps back, in thousandths, zero or more
     * @param lowStockMilli at or below this much left after the margin, the web says "few left"; zero or more
     * @return the state the storefront shows
     * @throws IllegalArgumentException when the margin or the threshold is negative
     */
    public static WebAvailability of(long onHandMilli, long safetyMarginMilli, long lowStockMilli) {
        if (safetyMarginMilli < 0 || lowStockMilli < 0) {
            throw new IllegalArgumentException("The margin and the threshold cannot be negative");
        }
        long left = Math.subtractExact(onHandMilli, safetyMarginMilli);
        if (left <= 0) {
            return OUT_OF_STOCK;
        }
        return left <= lowStockMilli ? LOW_STOCK : IN_STOCK;
    }
}
