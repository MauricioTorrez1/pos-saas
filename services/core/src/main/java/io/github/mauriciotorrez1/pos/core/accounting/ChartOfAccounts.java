package io.github.mauriciotorrez1.pos.core.accounting;

import io.github.mauriciotorrez1.pos.core.reporting.AuditEntry;
import io.github.mauriciotorrez1.pos.core.reporting.AuditLog;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.util.EnumMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.regex.Pattern;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ObjectNode;

/**
 * The chart of accounts of the business of the current transaction (ADR 0150): seeds the accounts of the automatic
 * entries, lists the chart, and lets the owner add, rename or deactivate accounts. The type and nature of every account
 * come from its SAT grouping code.
 */
@Service
public class ChartOfAccounts {

    /** Most characters of an account name. */
    public static final int MAX_NAME_LENGTH = 200;

    private static final Pattern NUMBER = Pattern.compile("^[0-9]{1,10}(\\.[0-9]{1,10}){1,3}$");
    private static final JsonMapper JSON = JsonMapper.builder().build();
    private static final String COLUMNS = "id, number, name, sat_code, level, parent_id, type, nature, system_key, active";

    private final JdbcTemplate jdbc;
    private final SatGroupingCodes satCodes;
    private final AuditLog auditLog;

    ChartOfAccounts(JdbcTemplate jdbc, SatGroupingCodes satCodes, AuditLog auditLog) {
        this.jdbc = jdbc;
        this.satCodes = satCodes;
        this.auditLog = auditLog;
    }

    /**
     * Creates the accounts of the automatic entries, and their summary accounts, that the business does not have yet.
     * Running it again, or from two threads at once, creates nothing more.
     */
    @Transactional
    public void ensureSeeded() {
        Integer seeded = jdbc.queryForObject("SELECT count(*) FROM ledger_account WHERE system_key IS NOT NULL", Integer.class);
        if (seeded != null && seeded == SystemAccount.values().length) {
            return;
        }
        for (SystemAccount account : SystemAccount.values()) {
            UUID parent = ensureGroup(account.satCode().substring(0, 3));
            AccountType type = AccountType.fromSatCode(account.satCode()).orElseThrow();
            jdbc.update("""
                    INSERT INTO ledger_account (number, name, sat_code, level, parent_id, type, nature, system_key)
                    VALUES (?, ?, ?, 2, ?, ?, ?, ?)
                    ON CONFLICT DO NOTHING
                    """, account.number(), account.accountName(), account.satCode(), parent, type.code(),
                    String.valueOf(type.natureFor(account.satCode())), account.key());
        }
    }

    /**
     * Lists the chart, summary accounts before their accounts.
     *
     * @return every account of the business, in account number order
     */
    @Transactional
    public List<LedgerAccount> list() {
        ensureSeeded();
        return jdbc.query("SELECT " + COLUMNS + " FROM ledger_account ORDER BY number", ChartOfAccounts::read);
    }

    /**
     * Reads one account.
     *
     * @param id the account
     * @return the account
     * @throws AccountingNotFoundException if the business has no such account
     */
    @Transactional(readOnly = true)
    public LedgerAccount find(UUID id) {
        return jdbc.query("SELECT " + COLUMNS + " FROM ledger_account WHERE id = ?", ChartOfAccounts::read, id).stream()
                .findFirst().orElseThrow(() -> new AccountingNotFoundException("account"));
    }

    /**
     * Returns the ids of the accounts of the automatic entries, seeding them first if needed.
     *
     * @return the id of every system account
     */
    @Transactional
    public Map<SystemAccount, UUID> systemAccountIds() {
        ensureSeeded();
        Map<SystemAccount, UUID> ids = new EnumMap<>(SystemAccount.class);
        jdbc.query("SELECT system_key, id FROM ledger_account WHERE system_key IS NOT NULL", row -> {
            for (SystemAccount account : SystemAccount.values()) {
                if (account.key().equals(row.getString("system_key"))) {
                    ids.put(account, row.getObject("id", UUID.class));
                }
            }
        });
        return ids;
    }

    /**
     * Adds an account entries can post to. Its summary account is created from the SAT catalog if missing.
     *
     * @param number  the account number of the business, such as {@code 601.01}
     * @param name    its name
     * @param satCode a level 2 grouping code of the SAT catalog
     * @param actorId the owner
     * @return the new account
     * @throws AccountingRequestException  if a field is invalid
     * @throws AccountingConflictException if the number is taken
     */
    @Transactional
    public LedgerAccount create(String number, String name, String satCode, UUID actorId) {
        ensureSeeded();
        String cleanNumber = number == null ? "" : number.strip();
        String cleanName = cleanName(name);
        if (!NUMBER.matcher(cleanNumber).matches()) {
            throw new AccountingRequestException("number must be digits with at least one dot, such as 601.01.");
        }
        SatCode code = Optional.ofNullable(satCode).flatMap(satCodes::find).filter(found -> found.level() == 2)
                .orElseThrow(() -> new AccountingRequestException("satCode must be a level 2 code of the SAT catalog, such as 601.84."));
        AccountType type = AccountType.fromSatCode(code.code())
                .orElseThrow(() -> new AccountingRequestException("Memorandum accounts (8xx) cannot hold entries."));
        Integer taken = jdbc.queryForObject("SELECT count(*) FROM ledger_account WHERE number = ?", Integer.class, cleanNumber);
        if (taken != null && taken > 0) {
            throw new AccountingConflictException("number_taken", "Another account already has number " + cleanNumber + ".");
        }
        UUID parent = ensureGroup(code.code().substring(0, 3));
        UUID id = jdbc.queryForObject("""
                INSERT INTO ledger_account (number, name, sat_code, level, parent_id, type, nature)
                VALUES (?, ?, ?, 2, ?, ?, ?) RETURNING id
                """, UUID.class, cleanNumber, cleanName, code.code(), parent, type.code(),
                String.valueOf(type.natureFor(code.code())));
        LedgerAccount created = find(id);
        auditLog.record(new AuditEntry(actorId, "ledger_account.created", "ledger_account", id, null, auditValue(created)));
        return created;
    }

    /**
     * Renames an account or turns it on or off. The accounts of the automatic entries can be renamed but never turned
     * off, and summary accounts are never turned off.
     *
     * @param id      the account
     * @param name    the new name
     * @param active  whether new entries may use it
     * @param actorId the owner
     * @return the account as it is now
     * @throws AccountingNotFoundException if the business has no such account
     * @throws AccountingRequestException  if the change is not allowed
     */
    @Transactional
    public LedgerAccount update(UUID id, String name, boolean active, UUID actorId) {
        LedgerAccount before = find(id);
        String cleanName = cleanName(name);
        if (!active && (before.systemKey() != null || before.level() == 1)) {
            throw new AccountingRequestException("The automatic entries and the summary accounts need this account; it can be renamed but not deactivated.");
        }
        jdbc.update("UPDATE ledger_account SET name = ?, active = ? WHERE id = ?", cleanName, active, id);
        LedgerAccount after = find(id);
        auditLog.record(new AuditEntry(actorId, "ledger_account.changed", "ledger_account", id, auditValue(before), auditValue(after)));
        return after;
    }

    /** Creates the summary account of a group from the SAT catalog if the business does not have it. */
    private UUID ensureGroup(String group) {
        SatCode code = satCodes.find(group).orElseThrow(() -> new IllegalStateException("Group " + group + " is not in the SAT catalog"));
        AccountType type = AccountType.fromSatCode(group).orElseThrow();
        jdbc.update("""
                INSERT INTO ledger_account (number, name, sat_code, level, type, nature)
                VALUES (?, ?, ?, 1, ?, ?)
                ON CONFLICT DO NOTHING
                """, group, code.name(), group, type.code(), String.valueOf(type.natureFor(group)));
        return jdbc.queryForObject("SELECT id FROM ledger_account WHERE number = ? AND level = 1", UUID.class, group);
    }

    private static String cleanName(String name) {
        String clean = name == null ? "" : name.strip();
        if (clean.isEmpty() || clean.length() > MAX_NAME_LENGTH) {
            throw new AccountingRequestException("name must have 1 to " + MAX_NAME_LENGTH + " characters.");
        }
        return clean;
    }

    private static String auditValue(LedgerAccount account) {
        ObjectNode value = JSON.createObjectNode();
        value.put("number", account.number());
        value.put("name", account.name());
        value.put("satCode", account.satCode());
        value.put("active", account.active());
        return value.toString();
    }

    static LedgerAccount read(ResultSet row, int number) throws SQLException {
        return new LedgerAccount(row.getObject("id", UUID.class), row.getString("number"), row.getString("name"),
                row.getString("sat_code"), row.getInt("level"), row.getObject("parent_id", UUID.class),
                AccountType.fromCode(row.getString("type")), row.getString("nature"), row.getString("system_key"),
                row.getBoolean("active"));
    }
}
