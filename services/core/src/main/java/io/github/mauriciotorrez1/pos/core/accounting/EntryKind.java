package io.github.mauriciotorrez1.pos.core.accounting;

/** The SAT kinds of entry (póliza): income, expense and journal (ADR 0150). */
public enum EntryKind {

    /** Póliza de ingresos (1): cuts and collections. */
    INCOME("income"),
    /** Póliza de egresos (2): payments to suppliers. */
    EXPENSE("expense"),
    /** Póliza de diario (3): purchases, cut revisions, reversals and most manual entries. */
    JOURNAL("journal");

    private final String code;

    EntryKind(String code) {
        this.code = code;
    }

    /**
     * Returns the value stored in {@code journal_entry.kind}.
     *
     * @return the lowercase code
     */
    public String code() {
        return code;
    }

    /**
     * Reads a stored or requested kind.
     *
     * @param code {@code income}, {@code expense} or {@code journal}
     * @return the kind, or {@code null} if the code is unknown
     */
    public static EntryKind fromCode(String code) {
        for (EntryKind kind : values()) {
            if (kind.code.equals(code)) {
                return kind;
            }
        }
        return null;
    }
}
