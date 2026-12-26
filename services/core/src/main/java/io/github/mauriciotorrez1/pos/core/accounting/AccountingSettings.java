package io.github.mauriciotorrez1.pos.core.accounting;

import io.github.mauriciotorrez1.pos.core.reporting.AuditEntry;
import io.github.mauriciotorrez1.pos.core.reporting.AuditLog;
import java.util.Locale;
import java.util.UUID;
import java.util.regex.Pattern;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ObjectNode;

/**
 * What the SAT XML needs and the core does not know otherwise: the RFC of the business (ADR 0150, section 9). Facturapi
 * keeps the issuer's data, so the owner types the RFC here once.
 */
@Service
public class AccountingSettings {

    private static final Pattern RFC = Pattern.compile("^[A-ZÑ&]{3,4}[0-9]{6}[A-Z0-9]{3}$");
    private static final JsonMapper JSON = JsonMapper.builder().build();

    private final JdbcTemplate jdbc;
    private final AuditLog auditLog;

    AccountingSettings(JdbcTemplate jdbc, AuditLog auditLog) {
        this.jdbc = jdbc;
        this.auditLog = auditLog;
    }

    /**
     * Reads the RFC of the business.
     *
     * @return the RFC, or {@code null} if nobody typed it yet
     */
    @Transactional(readOnly = true)
    public String rfc() {
        return jdbc.queryForList("SELECT rfc FROM accounting_setting", String.class).stream().findFirst().orElse(null);
    }

    /**
     * Stores the RFC of the business, uppercase, and writes the change to the audit log.
     *
     * @param rfc     the RFC of 12 (company) or 13 (person) characters, or {@code null} to clear it
     * @param actorId the owner
     * @return the RFC now stored
     * @throws AccountingRequestException if it is not a well-formed RFC
     */
    @Transactional
    public String changeRfc(String rfc, UUID actorId) {
        String clean = rfc == null || rfc.isBlank() ? null : rfc.strip().toUpperCase(Locale.ROOT);
        if (clean != null && !RFC.matcher(clean).matches()) {
            throw new AccountingRequestException("rfc must have 12 or 13 characters, such as ABC010101AB1.");
        }
        String before = rfc();
        jdbc.update("""
                INSERT INTO accounting_setting (rfc, updated_by) VALUES (?, ?)
                ON CONFLICT (tenant_id) DO UPDATE SET rfc = excluded.rfc, updated_by = excluded.updated_by, updated_at = now()
                """, clean, actorId);
        UUID tenant = jdbc.queryForObject("SELECT tenant_id FROM accounting_setting", UUID.class);
        auditLog.record(new AuditEntry(actorId, "accounting.settings_changed", "accounting_setting", tenant,
                value(before), value(clean)));
        return clean;
    }

    private static String value(String rfc) {
        ObjectNode value = JSON.createObjectNode();
        value.put("rfc", rfc);
        return value.toString();
    }
}
