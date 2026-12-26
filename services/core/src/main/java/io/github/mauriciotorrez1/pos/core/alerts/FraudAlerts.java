package io.github.mauriciotorrez1.pos.core.alerts;

import io.github.mauriciotorrez1.pos.core.reporting.AuditEntry;
import io.github.mauriciotorrez1.pos.core.reporting.AuditLog;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.time.Instant;
import java.time.LocalDate;
import java.time.OffsetDateTime;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.json.JsonMapper;

/** Lists the alerts of the current business and records the owner's review of each, in the audit log. */
@Service
public class FraudAlerts {

    /** The statuses an alert can be listed by. */
    public static final Set<String> STATUSES = Set.of("open", "acknowledged", "dismissed");
    /** The most alerts a list returns, newest first. */
    static final int LIST_LIMIT = 200;
    /** The longest note the owner can leave. */
    public static final int MAX_NOTE_LENGTH = 500;

    private static final String SELECT = """
            SELECT a.id, a.rule, a.user_id, u.display_name, a.summary, a.explanation, a.evidence::text, a.business_date,
                   a.detected_at, a.status, a.resolved_by, a.resolved_at, a.resolution_note, a.emailed_at IS NOT NULL
            FROM fraud_alert a LEFT JOIN app_user u ON u.id = a.user_id""";

    private final JdbcTemplate jdbc;
    private final TransactionTemplate transaction;
    private final AuditLog auditLog;
    private final JsonMapper json;

    FraudAlerts(JdbcTemplate jdbc, TransactionTemplate transaction, AuditLog auditLog, JsonMapper json) {
        this.jdbc = jdbc;
        this.transaction = transaction;
        this.auditLog = auditLog;
        this.json = json;
    }

    /**
     * Lists the alerts, newest first.
     *
     * @param status one of {@link #STATUSES}, or empty for all
     * @return at most {@value #LIST_LIMIT} alerts
     */
    public List<FraudAlert> list(Optional<String> status) {
        return transaction.execute(tx -> status.isPresent()
                ? jdbc.query(SELECT + " WHERE a.status = ? ORDER BY a.detected_at DESC, a.id DESC LIMIT " + LIST_LIMIT,
                this::map, status.get())
                : jdbc.query(SELECT + " ORDER BY a.detected_at DESC, a.id DESC LIMIT " + LIST_LIMIT, this::map));
    }

    /**
     * Reads one alert.
     *
     * @param id the alert
     * @return the alert
     * @throws FraudAlertNotFoundException when the business has no such alert
     */
    public FraudAlert find(UUID id) {
        List<FraudAlert> found = transaction.execute(tx -> jdbc.query(SELECT + " WHERE a.id = ?", this::map, id));
        if (found == null || found.isEmpty()) {
            throw new FraudAlertNotFoundException();
        }
        return found.get(0);
    }

    /**
     * Marks an open alert as reviewed and records who did it, and why, in the audit log.
     *
     * @param id      the alert
     * @param status  {@code acknowledged} (it was looked into) or {@code dismissed} (it was nothing)
     * @param note    what the owner wrote, or {@code null}
     * @param actorId the owner
     * @param now     the moment of the review
     * @return the reviewed alert
     * @throws FraudAlertNotFoundException        when the business has no such alert
     * @throws FraudAlertAlreadyResolvedException when it was already reviewed
     * @throws IllegalArgumentException           for another status or a note too long
     */
    public FraudAlert resolve(UUID id, String status, String note, UUID actorId, Instant now) {
        if (!"acknowledged".equals(status) && !"dismissed".equals(status)) {
            throw new IllegalArgumentException("Unknown review " + status);
        }
        String cleanNote = note == null || note.isBlank() ? null : note.strip();
        if (cleanNote != null && cleanNote.length() > MAX_NOTE_LENGTH) {
            throw new IllegalArgumentException("The note is too long");
        }
        return transaction.execute(tx -> {
            FraudAlert before = find(id);
            int changed = jdbc.update("""
                    UPDATE fraud_alert SET status = ?, resolved_by = ?, resolved_at = ?, resolution_note = ?
                    WHERE id = ? AND status = 'open'""", status, actorId, Periods.sql(now), cleanNote, id);
            if (changed == 0) {
                throw new FraudAlertAlreadyResolvedException();
            }
            auditLog.record(new AuditEntry(actorId, "fraud_alert." + status, "fraud_alert", id,
                    json.writeValueAsString(Map.of("status", before.status())),
                    json.writeValueAsString(cleanNote == null ? Map.of("status", status)
                            : Map.of("status", status, "note", cleanNote))));
            return find(id);
        });
    }

    private FraudAlert map(ResultSet row, int index) throws SQLException {
        OffsetDateTime resolvedAt = row.getObject(12, OffsetDateTime.class);
        return new FraudAlert(row.getObject(1, UUID.class), row.getString(2), row.getObject(3, UUID.class),
                row.getString(4), row.getString(5), row.getString(6), json.readTree(row.getString(7)),
                row.getObject(8, LocalDate.class), row.getObject(9, OffsetDateTime.class).toInstant(), row.getString(10),
                row.getObject(11, UUID.class), resolvedAt == null ? null : resolvedAt.toInstant(), row.getString(13),
                row.getBoolean(14));
    }
}
