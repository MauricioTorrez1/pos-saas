package io.github.mauriciotorrez1.pos.core.accounting;

import io.github.mauriciotorrez1.pos.core.reporting.AuditEntry;
import io.github.mauriciotorrez1.pos.core.reporting.AuditLog;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.Clock;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ObjectNode;

/**
 * The journal of the business of the current transaction (ADR 0150): stores entries in one go under the lock of the
 * business, reads them back, takes the manual entries of the owner and reverses an entry with another one. Nothing here
 * edits or removes an entry: the database refuses it, and it refuses to commit an entry that does not balance.
 */
@Service
public class Journal {

    /** The time zone of the business days. */
    public static final ZoneId BUSINESS_ZONE = ZoneId.of("America/Mexico_City");
    /** Most characters of a description or a reason. */
    public static final int MAX_TEXT_LENGTH = 300;
    /** Most lines of a manual entry. */
    public static final int MAX_MANUAL_LINES = 100;

    private static final JsonMapper JSON = JsonMapper.builder().build();
    private static final String ENTRY_COLUMNS = """
            e.id, e.number, e.entry_date, e.kind, e.source_type, e.source_id, e.description, e.note, e.reverses_entry_id,
            (SELECT r.id FROM journal_entry r WHERE r.reverses_entry_id = e.id) AS reversed_by, e.created_by, e.created_at""";

    private final JdbcTemplate jdbc;
    private final ChartOfAccounts chart;
    private final AuditLog auditLog;
    private final Clock clock;

    Journal(JdbcTemplate jdbc, ChartOfAccounts chart, AuditLog auditLog, Clock clock) {
        this.jdbc = jdbc;
        this.chart = chart;
        this.auditLog = auditLog;
        this.clock = clock;
    }

    /**
     * Takes the lock of the business for the rest of the transaction, so entry numbers and automatic entries are
     * assigned one at a time.
     */
    void lock() {
        jdbc.query("SELECT pg_advisory_xact_lock(hashtextextended('journal:' || current_tenant_id()::text, 0))", row -> {
        });
    }

    /**
     * Tells whether an automatic origin already has its entry.
     *
     * @param source   what made it
     * @param sourceId the record
     * @return {@code true} if the entry exists
     */
    boolean hasEntryFor(EntrySource source, UUID sourceId) {
        Integer found = jdbc.queryForObject("SELECT count(*) FROM journal_entry WHERE source_type = ? AND source_id = ?",
                Integer.class, source.code(), sourceId);
        return found != null && found > 0;
    }

    /**
     * Stores an entry and its lines with the next number. An automatic origin that already has its entry stores nothing.
     *
     * @param draft     the entry
     * @param createdBy who typed it, or {@code null} for the system
     * @return the id of the new entry, or empty if its origin already had one
     * @throws IllegalStateException if the draft does not balance or posts to an account it may not
     */
    @Transactional
    public Optional<UUID> post(EntryDraft draft, UUID createdBy) {
        lock();
        if (draft.sourceId() != null && hasEntryFor(draft.source(), draft.sourceId())) {
            return Optional.empty();
        }
        if (draft.totalDebitCents() != draft.totalCreditCents()) {
            throw new IllegalStateException("The entry does not balance: debits " + draft.totalDebitCents()
                    + " and credits " + draft.totalCreditCents());
        }
        Long last = jdbc.queryForObject("SELECT COALESCE(max(number), 0) FROM journal_entry", Long.class);
        UUID id = jdbc.queryForObject("""
                INSERT INTO journal_entry (number, entry_date, kind, source_type, source_id, description, note,
                                           reverses_entry_id, created_by)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id
                """, UUID.class, (last == null ? 0 : last) + 1, draft.date(), draft.kind().code(), draft.source().code(),
                draft.sourceId(), truncate(draft.description()), draft.note(), draft.reverses(), createdBy);
        int number = 1;
        for (EntryDraft.Line line : draft.lines()) {
            jdbc.update("""
                    INSERT INTO journal_line (entry_id, line_number, account_id, debit_cents, credit_cents, description)
                    VALUES (?, ?, ?, ?, ?, ?)
                    """, id, number++, line.accountId(), line.debitCents(), line.creditCents(), truncate(line.description()));
        }
        return Optional.of(id);
    }

    /**
     * Lists the entries of a range of days with their lines, oldest first.
     *
     * @param from the first day
     * @param to   the last day, included
     * @return the entries
     */
    @Transactional(readOnly = true)
    public List<JournalEntry> list(LocalDate from, LocalDate to) {
        List<EntryHead> heads = jdbc.query("SELECT " + ENTRY_COLUMNS + " FROM journal_entry e WHERE e.entry_date BETWEEN ? AND ? "
                + "ORDER BY e.entry_date, e.number", (row, n) -> readHead(row), from, to);
        Map<UUID, List<JournalEntry.Line>> lines = new LinkedHashMap<>();
        jdbc.query("""
                SELECT l.entry_id, l.line_number, l.account_id, a.number, a.name, a.sat_code, l.debit_cents, l.credit_cents, l.description
                FROM journal_line l JOIN journal_entry e ON e.id = l.entry_id JOIN ledger_account a ON a.id = l.account_id
                WHERE e.entry_date BETWEEN ? AND ?
                ORDER BY l.entry_id, l.line_number
                """, row -> {
            lines.computeIfAbsent(row.getObject("entry_id", UUID.class), key -> new ArrayList<>()).add(readLine(row));
        }, from, to);
        return heads.stream().map(head -> head.with(lines.getOrDefault(head.id(), List.of()))).toList();
    }

    /**
     * Reads one entry with its lines.
     *
     * @param id the entry
     * @return the entry
     * @throws AccountingNotFoundException if the business has no such entry
     */
    @Transactional(readOnly = true)
    public JournalEntry find(UUID id) {
        EntryHead head = jdbc.query("SELECT " + ENTRY_COLUMNS + " FROM journal_entry e WHERE e.id = ?", (row, n) -> readHead(row), id)
                .stream().findFirst().orElseThrow(() -> new AccountingNotFoundException("entry"));
        List<JournalEntry.Line> lines = jdbc.query("""
                SELECT l.line_number, l.account_id, a.number, a.name, a.sat_code, l.debit_cents, l.credit_cents, l.description
                FROM journal_line l JOIN ledger_account a ON a.id = l.account_id
                WHERE l.entry_id = ? ORDER BY l.line_number
                """, (row, n) -> readLine(row), id);
        return head.with(lines);
    }

    /**
     * Stores an entry typed by the owner, after checking that it balances, posts only to active accounts and is not
     * dated in the future. It goes to the audit log in the same transaction.
     *
     * @param request the entry
     * @param actorId the owner
     * @return the stored entry
     * @throws AccountingRequestException if the entry is invalid; nothing is stored
     */
    @Transactional
    public JournalEntry recordManual(ManualEntryRequest request, UUID actorId) {
        if (request == null) {
            throw new AccountingRequestException("The body must hold the entry.");
        }
        EntryKind kind = EntryKind.fromCode(request.kind() == null ? "journal" : request.kind());
        if (kind == null) {
            throw new AccountingRequestException("kind must be income, expense or journal.");
        }
        if (request.date() == null || request.date().isAfter(LocalDate.now(clock.withZone(BUSINESS_ZONE)))) {
            throw new AccountingRequestException("date is required and cannot be in the future.");
        }
        String description = requiredText(request.description(), "description");
        List<ManualEntryRequest.Line> requested = request.lines() == null ? List.of() : request.lines();
        if (requested.size() < 2 || requested.size() > MAX_MANUAL_LINES) {
            throw new AccountingRequestException("An entry needs 2 to " + MAX_MANUAL_LINES + " lines.");
        }
        List<EntryDraft.Line> lines = new ArrayList<>();
        for (int i = 0; i < requested.size(); i++) {
            ManualEntryRequest.Line line = requested.get(i);
            int position = i + 1;
            if (line == null || line.accountId() == null) {
                throw new AccountingRequestException("Line " + position + " needs an account.");
            }
            long debit = line.debitCents() == null ? 0 : line.debitCents();
            long credit = line.creditCents() == null ? 0 : line.creditCents();
            if (debit < 0 || credit < 0 || (debit > 0) == (credit > 0)) {
                throw new AccountingRequestException("Line " + position + " needs a debit or a credit greater than zero, not both.");
            }
            LedgerAccount account;
            try {
                account = chart.find(line.accountId());
            } catch (AccountingNotFoundException missing) {
                throw new AccountingRequestException("Line " + position + " uses an account the business does not have.");
            }
            if (!account.postable()) {
                throw new AccountingRequestException("Line " + position + " uses " + account.number()
                        + ", which is a summary account or is deactivated.");
            }
            String lineText = line.description() == null || line.description().isBlank() ? description
                    : requiredText(line.description(), "line description");
            lines.add(new EntryDraft.Line(account.id(), debit, credit, lineText));
        }
        EntryDraft draft = new EntryDraft(request.date(), kind, EntrySource.MANUAL, null, description, null, null, lines);
        if (draft.totalDebitCents() != draft.totalCreditCents()) {
            throw new AccountingRequestException("The entry does not balance: debits " + Money.pesos(draft.totalDebitCents())
                    + " and credits " + Money.pesos(draft.totalCreditCents()) + ".");
        }
        UUID id = post(draft, actorId).orElseThrow();
        JournalEntry stored = find(id);
        auditLog.record(new AuditEntry(actorId, "journal_entry.recorded", "journal_entry", id, null, auditValue(stored, null)));
        return stored;
    }

    /**
     * Reverses an entry with another one dated today, with debits and credits swapped. An entry is reversed once.
     *
     * @param id      the entry to reverse
     * @param reason  why, for the accountant
     * @param actorId the owner
     * @return the reversal
     * @throws AccountingNotFoundException if the business has no such entry
     * @throws AccountingConflictException if it was already reversed, or is itself a reversal
     */
    @Transactional
    public JournalEntry reverse(UUID id, String reason, UUID actorId) {
        String why = requiredText(reason, "reason");
        lock();
        JournalEntry original = find(id);
        if (original.reversedByEntryId() != null) {
            throw new AccountingConflictException("already_reversed", "Entry " + original.number() + " was already reversed.");
        }
        if (original.reversesEntryId() != null) {
            throw new AccountingConflictException("is_reversal", "Entry " + original.number()
                    + " is a reversal; record a new entry instead of reversing it.");
        }
        List<EntryDraft.Line> lines = original.lines().stream()
                .map(line -> new EntryDraft.Line(line.accountId(), line.creditCents(), line.debitCents(), line.description()))
                .toList();
        String description = "Reversión de la póliza " + original.number() + ": " + why;
        EntryDraft draft = new EntryDraft(LocalDate.now(clock.withZone(BUSINESS_ZONE)), EntryKind.JOURNAL, EntrySource.REVERSAL,
                null, description, null, original.id(), lines);
        UUID reversalId = post(draft, actorId).orElseThrow();
        JournalEntry reversal = find(reversalId);
        auditLog.record(new AuditEntry(actorId, "journal_entry.reversed", "journal_entry", original.id(), null,
                auditValue(reversal, why)));
        return reversal;
    }

    private static String requiredText(String text, String field) {
        String clean = text == null ? "" : text.strip();
        if (clean.isEmpty() || clean.length() > MAX_TEXT_LENGTH) {
            throw new AccountingRequestException(field + " must have 1 to " + MAX_TEXT_LENGTH + " characters.");
        }
        return clean;
    }

    private static String truncate(String text) {
        return text.length() <= MAX_TEXT_LENGTH ? text : text.substring(0, MAX_TEXT_LENGTH - 1) + "…";
    }

    private static String auditValue(JournalEntry entry, String reason) {
        ObjectNode value = JSON.createObjectNode();
        value.put("number", entry.number());
        value.put("date", entry.date().toString());
        value.put("totalCents", entry.totalCents());
        if (entry.reversesEntryId() != null) {
            value.put("reversesEntryId", entry.reversesEntryId().toString());
        }
        if (reason != null) {
            value.put("reason", reason);
        }
        return value.toString();
    }

    private static EntryHead readHead(ResultSet row) throws SQLException {
        return new EntryHead(row.getObject("id", UUID.class), row.getLong("number"), row.getObject("entry_date", LocalDate.class),
                row.getString("kind"), row.getString("source_type"), row.getObject("source_id", UUID.class), row.getString("description"),
                row.getString("note"), row.getObject("reverses_entry_id", UUID.class), row.getObject("reversed_by", UUID.class),
                row.getObject("created_by", UUID.class), row.getTimestamp("created_at").toInstant());
    }

    private static JournalEntry.Line readLine(ResultSet row) throws SQLException {
        return new JournalEntry.Line(row.getInt("line_number"), row.getObject("account_id", UUID.class), row.getString("number"),
                row.getString("name"), row.getString("sat_code"), row.getLong("debit_cents"), row.getLong("credit_cents"),
                row.getString("description"));
    }

    /** The columns of an entry before its lines are read. */
    private record EntryHead(UUID id, long number, LocalDate date, String kind, String source, UUID sourceId,
                             String description, String note, UUID reversesEntryId, UUID reversedByEntryId,
                             UUID createdBy, Instant createdAt) {

        JournalEntry with(List<JournalEntry.Line> lines) {
            long total = lines.stream().mapToLong(JournalEntry.Line::debitCents).sum();
            return new JournalEntry(id, number, date, kind, source, sourceId, description, note, reversesEntryId,
                    reversedByEntryId, createdBy, createdAt, total, List.copyOf(lines));
        }
    }
}
