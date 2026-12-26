package io.github.mauriciotorrez1.pos.core.accounting;

import java.time.LocalDate;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * The reports the accountant reads, all computed from the journal of the business of the current transaction
 * (ADR 0150, sections 6 to 8): the trial balance, the income statement and the VAT of a range of days.
 */
@Service
public class AccountingReports {

    private final JdbcTemplate jdbc;
    private final ChartOfAccounts chart;

    AccountingReports(JdbcTemplate jdbc, ChartOfAccounts chart) {
        this.jdbc = jdbc;
        this.chart = chart;
    }

    /**
     * Builds the trial balance: for each account with a balance or movements, the opening balance, the debits, the
     * credits and the closing balance, each on the side of the account's nature. Summary accounts add up their accounts.
     *
     * @param from the first day
     * @param to   the last day, included
     * @return the trial balance
     */
    @Transactional
    public TrialBalance trialBalance(LocalDate from, LocalDate to) {
        chart.ensureSeeded();
        List<Movement> movements = movements(from, to);
        Map<UUID, long[]> groups = new LinkedHashMap<>();
        for (Movement movement : movements) {
            if (movement.account().level() == 2) {
                long[] sums = groups.computeIfAbsent(movement.account().parentId(), key -> new long[3]);
                sums[0] += movement.before();
                sums[1] += movement.debit();
                sums[2] += movement.credit();
            }
        }
        List<TrialBalance.Row> rows = new ArrayList<>();
        long debits = 0;
        long credits = 0;
        for (Movement movement : movements) {
            LedgerAccount account = movement.account();
            long[] sums = account.level() == 1 ? groups.getOrDefault(account.id(), new long[3])
                    : new long[] {movement.before(), movement.debit(), movement.credit()};
            if (sums[0] == 0 && sums[1] == 0 && sums[2] == 0) {
                continue;
            }
            long sign = "D".equals(account.nature()) ? 1 : -1;
            long opening = sign * sums[0];
            long closing = opening + sign * (sums[1] - sums[2]);
            rows.add(new TrialBalance.Row(account.id(), account.number(), account.name(), account.satCode(), account.level(),
                    account.nature(), opening, sums[1], sums[2], closing));
            if (account.level() == 2) {
                debits += sums[1];
                credits += sums[2];
            }
        }
        return new TrialBalance(from, to, rows, debits, credits);
    }

    /**
     * Builds the income statement of a range of days from the movements of the result accounts.
     *
     * @param from the first day
     * @param to   the last day, included
     * @return the statement
     */
    @Transactional
    public IncomeStatement incomeStatement(LocalDate from, LocalDate to) {
        chart.ensureSeeded();
        Map<AccountType, List<IncomeStatement.AccountAmount>> byType = new LinkedHashMap<>();
        for (Movement movement : movements(from, to)) {
            LedgerAccount account = movement.account();
            long natural = "D".equals(account.nature()) ? movement.debit() - movement.credit() : movement.credit() - movement.debit();
            if (account.level() != 2 || natural == 0) {
                continue;
            }
            byType.computeIfAbsent(account.type(), key -> new ArrayList<>())
                    .add(new IncomeStatement.AccountAmount(account.number(), account.name(), account.satCode(), natural));
        }
        long revenue = total(byType, AccountType.REVENUE);
        long deductions = total(byType, AccountType.REVENUE_DEDUCTION);
        long netSales = revenue - deductions;
        long cost = total(byType, AccountType.COST);
        long gross = netSales - cost;
        long expenses = total(byType, AccountType.EXPENSE);
        long operating = gross - expenses;
        long financialExpenses = total(byType, AccountType.FINANCIAL_EXPENSE);
        long financialIncome = total(byType, AccountType.FINANCIAL_INCOME);
        long otherExpenses = total(byType, AccountType.OTHER_EXPENSE);
        long otherIncome = total(byType, AccountType.OTHER_INCOME);
        long beforeTax = operating - financialExpenses + financialIncome - otherExpenses + otherIncome;
        return new IncomeStatement(from, to,
                section(byType, AccountType.REVENUE, revenue, netSales),
                section(byType, AccountType.REVENUE_DEDUCTION, deductions, netSales),
                IncomeStatement.Total.of(netSales, netSales),
                section(byType, AccountType.COST, cost, netSales),
                IncomeStatement.Total.of(gross, netSales),
                section(byType, AccountType.EXPENSE, expenses, netSales),
                IncomeStatement.Total.of(operating, netSales),
                section(byType, AccountType.FINANCIAL_EXPENSE, financialExpenses, netSales),
                section(byType, AccountType.FINANCIAL_INCOME, financialIncome, netSales),
                section(byType, AccountType.OTHER_EXPENSE, otherExpenses, netSales),
                section(byType, AccountType.OTHER_INCOME, otherIncome, netSales),
                IncomeStatement.Total.of(beforeTax, netSales));
    }

    /**
     * Builds the VAT summary of a range of days from the accounts with the VAT and sales grouping codes.
     *
     * @param from the first day
     * @param to   the last day, included
     * @return the summary
     */
    @Transactional
    public VatSummary vatSummary(LocalDate from, LocalDate to) {
        chart.ensureSeeded();
        Map<String, long[]> bySatCode = new LinkedHashMap<>();
        for (Movement movement : movements(from, to)) {
            if (movement.account().level() != 2) {
                continue;
            }
            long[] sums = bySatCode.computeIfAbsent(movement.account().satCode(), key -> new long[3]);
            sums[0] += movement.before();
            sums[1] += movement.debit();
            sums[2] += movement.credit();
        }
        List<VatSummary.Base> bases = List.of(
                base(bySatCode, "16 %", "401.01", "402.01"),
                base(bySatCode, "8 % (zona fronteriza norte)", "401.39", "402.05"),
                base(bySatCode, "0 %", "401.04", "402.02"),
                base(bySatCode, "Exentas", "401.07", "402.03"));
        long collected = credit(bySatCode, "208.01");
        long uncollected = credit(bySatCode, "209.01");
        long uncollectedBalance = closingCredit(bySatCode, "209.01");
        long creditablePaid = -credit(bySatCode, "118.01");
        long creditablePending = -closingCredit(bySatCode, "119.01");
        return new VatSummary(from, to, bases, collected, uncollected, uncollectedBalance, creditablePaid, creditablePending,
                collected - creditablePaid);
    }

    /** Every account with its balance before the range and its debits and credits inside it. */
    private List<Movement> movements(LocalDate from, LocalDate to) {
        return jdbc.query("""
                SELECT a.id, a.number, a.name, a.sat_code, a.level, a.parent_id, a.type, a.nature, a.system_key, a.active,
                       COALESCE(sum(l.debit_cents - l.credit_cents) FILTER (WHERE e.entry_date < ?), 0) AS before,
                       COALESCE(sum(l.debit_cents) FILTER (WHERE e.entry_date >= ?), 0) AS debit,
                       COALESCE(sum(l.credit_cents) FILTER (WHERE e.entry_date >= ?), 0) AS credit
                FROM ledger_account a
                LEFT JOIN journal_line l ON l.account_id = a.id
                LEFT JOIN journal_entry e ON e.id = l.entry_id AND e.entry_date <= ?
                GROUP BY a.id, a.number, a.name, a.sat_code, a.level, a.parent_id, a.type, a.nature, a.system_key, a.active
                ORDER BY a.number
                """, (row, n) -> new Movement(ChartOfAccounts.read(row, n), row.getLong("before"), row.getLong("debit"),
                row.getLong("credit")), from, from, from, to);
    }

    private static long total(Map<AccountType, List<IncomeStatement.AccountAmount>> byType, AccountType type) {
        return byType.getOrDefault(type, List.of()).stream().mapToLong(IncomeStatement.AccountAmount::cents).sum();
    }

    private static IncomeStatement.Section section(Map<AccountType, List<IncomeStatement.AccountAmount>> byType,
                                                   AccountType type, long total, long netSales) {
        return new IncomeStatement.Section(IncomeStatement.Total.of(total, netSales), byType.getOrDefault(type, List.of()));
    }

    private static VatSummary.Base base(Map<String, long[]> bySatCode, String label, String salesCode, String returnsCode) {
        long sales = credit(bySatCode, salesCode);
        long returns = -credit(bySatCode, returnsCode);
        return new VatSummary.Base(label, sales, returns, sales - returns);
    }

    /** Credits less debits inside the range. */
    private static long credit(Map<String, long[]> bySatCode, String satCode) {
        long[] sums = bySatCode.getOrDefault(satCode, new long[3]);
        return sums[2] - sums[1];
    }

    /** The balance at the end of the range, on the credit side. */
    private static long closingCredit(Map<String, long[]> bySatCode, String satCode) {
        long[] sums = bySatCode.getOrDefault(satCode, new long[3]);
        return -sums[0] + sums[2] - sums[1];
    }

    /** An account, its balance before the range (debits less credits) and its movements inside it. */
    private record Movement(LedgerAccount account, long before, long debit, long credit) {
    }
}
