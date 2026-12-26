package io.github.mauriciotorrez1.pos.core.alerts;

import io.github.mauriciotorrez1.pos.core.reporting.ReportingProperties;
import io.github.mauriciotorrez1.pos.tenant.TenantContext;
import java.time.Duration;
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
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.json.JsonMapper;

/**
 * Runs the rules of the current business and stores what they find (ADR 0146). Running it again finds the same
 * things and stores nothing new: each finding has a unique key, a rule says nothing about the same person, change or
 * day for {@link #COOL_DOWN}, and a business gets at most its daily cap of new alerts.
 */
@Service
public class FraudAlertEngine {

    /** After an alert, the same rule waits this long before it speaks of the same subject again. */
    static final Duration COOL_DOWN = Duration.ofDays(7);

    private final List<FraudRule> rules;
    private final FraudAlertSettings settings;
    private final StaffNames staffNames;
    private final FraudAlertNotifier notifier;
    private final JdbcTemplate jdbc;
    private final TransactionTemplate transaction;
    private final JsonMapper json;
    private final ZoneId zone;

    FraudAlertEngine(List<FraudRule> rules, FraudAlertSettings settings, StaffNames staffNames, FraudAlertNotifier notifier,
                     JdbcTemplate jdbc, TransactionTemplate transaction, JsonMapper json, ReportingProperties reporting) {
        this.rules = rules.stream().sorted((a, b) -> a.kind().compareTo(b.kind())).toList();
        this.settings = settings;
        this.staffNames = staffNames;
        this.notifier = notifier;
        this.jdbc = jdbc;
        this.transaction = transaction;
        this.json = json;
        this.zone = reporting.zone();
    }

    /**
     * Evaluates every rule the owner left on, stores the new findings and sends them to the owner e-mail.
     *
     * @param now the moment of the evaluation
     * @return the ids of the alerts stored by this run, in the order they were found
     * @throws IllegalStateException if no business is set for the current thread
     */
    public List<UUID> evaluate(Instant now) {
        TenantContext.current().orElseThrow(() -> new IllegalStateException("The fraud alerts need a business"));
        List<UUID> stored = transaction.execute(status -> storeFindings(now));
        notifier.sendPending(now);
        return stored == null ? List.of() : stored;
    }

    private List<UUID> storeFindings(Instant now) {
        FraudAlertThresholds thresholds = settings.current();
        FraudRule.Context context = new FraudRule.Context(now, zone, thresholds, staffNames.load());
        LocalDate today = LocalDate.ofInstant(now, zone);
        long room = thresholds.dailyCap() - storedOn(today);
        List<UUID> stored = new ArrayList<>();
        for (FraudRule rule : rules) {
            if (!rule.enabled(thresholds)) {
                continue;
            }
            for (AlertCandidate candidate : rule.find(context)) {
                if (stored.size() >= room) {
                    return stored;
                }
                if (!coolingDown(candidate, now)) {
                    insert(candidate, now, today).ifPresent(stored::add);
                }
            }
        }
        return stored;
    }

    private long storedOn(LocalDate day) {
        Long count = jdbc.queryForObject("SELECT count(*) FROM fraud_alert WHERE business_date = ?", Long.class, day);
        return count == null ? 0 : count;
    }

    private boolean coolingDown(AlertCandidate candidate, Instant now) {
        Boolean recent = jdbc.queryForObject("""
                SELECT EXISTS (SELECT 1 FROM fraud_alert WHERE rule = ? AND subject_key = ? AND detected_at > ?)""",
                Boolean.class, candidate.rule().id(), candidate.subjectKey(), Periods.sql(now.minus(COOL_DOWN)));
        return Boolean.TRUE.equals(recent);
    }

    private Optional<UUID> insert(AlertCandidate candidate, Instant now, LocalDate today) {
        List<UUID> id = jdbc.queryForList("""
                INSERT INTO fraud_alert (rule, subject_key, dedupe_key, user_id, summary, explanation, evidence,
                                         business_date, detected_at)
                VALUES (?, ?, ?, ?, ?, ?, ?::jsonb, ?, ?)
                ON CONFLICT (tenant_id, dedupe_key) DO NOTHING
                RETURNING id""", UUID.class, candidate.rule().id(), candidate.subjectKey(), candidate.dedupeKey(),
                candidate.userId(), candidate.summary(), candidate.explanation(), evidence(candidate), today,
                Periods.sql(now));
        return id.stream().findFirst();
    }

    private String evidence(AlertCandidate candidate) {
        List<Map<String, Object>> items = new ArrayList<>();
        for (EvidenceItem item : candidate.items()) {
            Map<String, Object> entry = new LinkedHashMap<>();
            entry.put("kind", item.kind());
            entry.put("id", item.id().toString());
            entry.put("at", item.at().toString());
            entry.put("amountCents", item.amountCents());
            entry.put("label", item.label());
            entry.put("productId", item.productId() == null ? null : item.productId().toString());
            items.add(entry);
        }
        Map<String, Object> evidence = new LinkedHashMap<>();
        evidence.put("numbers", candidate.numbers());
        evidence.put("items", items);
        return json.writeValueAsString(evidence);
    }
}
