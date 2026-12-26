package io.github.mauriciotorrez1.pos.core.accounting;

import java.time.LocalDate;
import java.util.List;

/**
 * The accounting income statement of a range of days, from the journal (ADR 0150, section 7). Every amount is in
 * cents, before income tax.
 *
 * @param from              the first day
 * @param to                the last day, included
 * @param revenue           sales and other revenue (401, 403)
 * @param deductions        returns, discounts and rebates (402)
 * @param netSales          revenue less deductions
 * @param costOfSales       cost of sales (5xx)
 * @param grossProfit       net sales less cost
 * @param expenses          general expenses (6xx)
 * @param operatingProfit   gross profit less expenses
 * @param financialExpenses financial expenses (701)
 * @param financialIncome   financial income (702)
 * @param otherExpenses     other expenses, such as cash shortages (703)
 * @param otherIncome       other income, such as cash overages (704)
 * @param profitBeforeTax   what is left before income tax
 */
public record IncomeStatement(LocalDate from, LocalDate to, Section revenue, Section deductions, Total netSales,
                              Section costOfSales, Total grossProfit, Section expenses, Total operatingProfit,
                              Section financialExpenses, Section financialIncome, Section otherExpenses,
                              Section otherIncome, Total profitBeforeTax) {

    /**
     * An amount and its share of net sales.
     *
     * @param cents   the amount
     * @param shareBp its share of net sales in basis points, rounded half up, or {@code null} without net sales
     */
    public record Total(long cents, Integer shareBp) {

        static Total of(long cents, long netSales) {
            return new Total(cents, netSales <= 0 ? null : Math.toIntExact(Money.share(cents, 10_000, netSales)));
        }
    }

    /**
     * A section with its accounts.
     *
     * @param total    the sum of its accounts
     * @param accounts each account with movements in the range
     */
    public record Section(Total total, List<AccountAmount> accounts) {
    }

    /**
     * One account of a section.
     *
     * @param number  its number
     * @param name    its name
     * @param satCode its grouping code
     * @param cents   its movement in the range, on the side of its nature
     */
    public record AccountAmount(String number, String name, String satCode, long cents) {
    }
}
