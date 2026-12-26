package io.github.mauriciotorrez1.pos.core.accounting;

import java.util.Optional;
import java.util.Set;

/**
 * What an account is, deduced from its SAT grouping code (código agrupador, Anexo 24) so nobody types it by hand
 * (ADR 0150). The type decides the section of the income statement and the nature, the side its balance grows on.
 */
public enum AccountType {

    /** 1xx. */
    ASSET("asset"),
    /** 2xx. */
    LIABILITY("liability"),
    /** 3xx. */
    EQUITY("equity"),
    /** 401 and 403. */
    REVENUE("revenue"),
    /** 402: returns, discounts and rebates on sales. */
    REVENUE_DEDUCTION("revenue_deduction"),
    /** 5xx. */
    COST("cost"),
    /** 6xx. */
    EXPENSE("expense"),
    /** 701. */
    FINANCIAL_EXPENSE("financial_expense"),
    /** 702. */
    FINANCIAL_INCOME("financial_income"),
    /** 703. */
    OTHER_EXPENSE("other_expense"),
    /** 704. */
    OTHER_INCOME("other_income");

    /** Asset groups whose balance is a credit: allowances, accumulated depreciation and amortization. */
    private static final Set<String> CONTRA_ASSETS = Set.of("108", "116", "171", "172", "183");

    private final String code;

    AccountType(String code) {
        this.code = code;
    }

    /**
     * Returns the value stored in {@code ledger_account.type}.
     *
     * @return the lowercase code
     */
    public String code() {
        return code;
    }

    /**
     * Reads a stored type.
     *
     * @param code the value of {@code ledger_account.type}
     * @return the type
     * @throws IllegalArgumentException if the code is unknown
     */
    public static AccountType fromCode(String code) {
        for (AccountType type : values()) {
            if (type.code.equals(code)) {
                return type;
            }
        }
        throw new IllegalArgumentException("Unknown account type " + code);
    }

    /**
     * Deduces the type from a grouping code.
     *
     * @param satCode a level 1 or 2 grouping code, such as {@code 401.01}
     * @return the type, or empty for memorandum accounts (8xx) and codes outside the catalog
     */
    public static Optional<AccountType> fromSatCode(String satCode) {
        String group = satCode.length() >= 3 ? satCode.substring(0, 3) : "";
        return Optional.ofNullable(switch (group.isEmpty() ? '0' : group.charAt(0)) {
            case '1' -> ASSET;
            case '2' -> LIABILITY;
            case '3' -> EQUITY;
            case '4' -> "402".equals(group) ? REVENUE_DEDUCTION : REVENUE;
            case '5' -> COST;
            case '6' -> EXPENSE;
            case '7' -> switch (group) {
                case "701" -> FINANCIAL_EXPENSE;
                case "702" -> FINANCIAL_INCOME;
                case "703" -> OTHER_EXPENSE;
                case "704" -> OTHER_INCOME;
                default -> null;
            };
            default -> null;
        });
    }

    /**
     * Returns the nature of an account with this type and grouping code: {@code D} (debit) or {@code A} (acreedora,
     * credit), as the SAT XML spells it.
     *
     * @param satCode the grouping code, to tell the contra assets
     * @return {@code 'D'} or {@code 'A'}
     */
    public char natureFor(String satCode) {
        return switch (this) {
            case ASSET -> CONTRA_ASSETS.contains(satCode.substring(0, 3)) ? 'A' : 'D';
            case REVENUE_DEDUCTION, COST, EXPENSE, FINANCIAL_EXPENSE, OTHER_EXPENSE -> 'D';
            case LIABILITY, EQUITY, REVENUE, FINANCIAL_INCOME, OTHER_INCOME -> 'A';
        };
    }
}
