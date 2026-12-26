package io.github.mauriciotorrez1.pos.core.accounting;

import java.math.BigInteger;

/** Integer money helpers of the accounting module: cents in, cents or text out, never a {@code double} (ADR 0011). */
final class Money {

    private Money() {
    }

    /**
     * Returns {@code amount x numerator / denominator}, rounded half up. Used to split a VAT or an amount by a share.
     *
     * @param amount      cents, zero or positive
     * @param numerator   the share, zero or positive
     * @param denominator the whole, positive
     * @return cents; zero when the denominator is not positive
     */
    static long share(long amount, long numerator, long denominator) {
        if (denominator <= 0 || amount == 0 || numerator == 0) {
            return 0;
        }
        BigInteger product = BigInteger.valueOf(amount).multiply(BigInteger.valueOf(numerator));
        BigInteger[] quotientAndRemainder = product.divideAndRemainder(BigInteger.valueOf(denominator));
        BigInteger rounded = quotientAndRemainder[1].abs().shiftLeft(1).compareTo(BigInteger.valueOf(denominator)) >= 0
                ? quotientAndRemainder[0].add(BigInteger.valueOf(product.signum())) : quotientAndRemainder[0];
        return rounded.longValueExact();
    }

    /**
     * Returns the cents of {@code quantity x unit cost}: thousandths of a unit times millionths of a peso, divided by
     * 10,000,000 and rounded half up (ADR 0011).
     *
     * @param quantityMilli thousandths of a unit
     * @param unitCostE6    millionths of a peso
     * @return cents
     */
    static long costCents(long quantityMilli, long unitCostE6) {
        return share(quantityMilli, unitCostE6, 10_000_000L);
    }

    /**
     * Writes cents as pesos with two decimals and a dot, such as {@code 1234.50} or {@code -0.07}, for CSV and XML.
     *
     * @param cents the amount
     * @return the decimal text
     */
    static String pesos(long cents) {
        String sign = cents < 0 ? "-" : "";
        long absolute = Math.abs(cents);
        return sign + (absolute / 100) + "." + String.format("%02d", absolute % 100);
    }
}
