package io.github.mauriciotorrez1.pos.core.accounting;

import java.time.LocalDate;
import java.util.List;

/**
 * The VAT of a range of days, from the journal (ADR 0150, section 8). A worksheet for the accountant, not the return.
 *
 * @param from                     the first day
 * @param to                       the last day, included
 * @param bases                    the net sales base of each rate
 * @param collectedCents           VAT charged and collected in the range (208.01)
 * @param uncollectedCents         VAT charged on the customers' accounts in the range, less what became collected (209.01)
 * @param uncollectedBalanceCents  VAT still uncollected at the end of the range
 * @param creditablePaidCents      creditable VAT of the purchases paid in the range (118.01)
 * @param creditablePendingCents   VAT of purchases still unpaid at the end of the range (119.01)
 * @param payableCents             collected less creditable paid: positive to pay, negative in favor of the business
 */
public record VatSummary(LocalDate from, LocalDate to, List<Base> bases, long collectedCents, long uncollectedCents,
                         long uncollectedBalanceCents, long creditablePaidCents, long creditablePendingCents,
                         long payableCents) {

    /**
     * The sales of one VAT rate.
     *
     * @param rate         the rate, in words
     * @param salesCents   the base sold
     * @param returnsCents the base returned or rebated
     * @param netCents     sales less returns
     */
    public record Base(String rate, long salesCents, long returnsCents, long netCents) {
    }
}
