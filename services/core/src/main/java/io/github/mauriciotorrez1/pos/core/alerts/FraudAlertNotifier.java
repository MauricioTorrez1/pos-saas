package io.github.mauriciotorrez1.pos.core.alerts;

import io.github.mauriciotorrez1.pos.core.reporting.EmailNotConfiguredException;
import io.github.mauriciotorrez1.pos.core.reporting.EmailRejectedException;
import io.github.mauriciotorrez1.pos.core.reporting.EmailSender;
import io.github.mauriciotorrez1.pos.core.reporting.EmailUnavailableException;
import io.github.mauriciotorrez1.pos.core.reporting.ReportingProperties;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * Sends the open alerts not yet e-mailed to the owner, in one message, through the channel of the cut reports
 * (ADR 0052): the same provider, the same owner address and default recipient, no new secret. Without a provider key
 * or a recipient the alerts stay in the panel only. A failed message is tried again on the next evaluation, with the
 * same idempotency key while the set of alerts is the same.
 */
@Component
class FraudAlertNotifier {

    private static final Logger LOG = LoggerFactory.getLogger(FraudAlertNotifier.class);
    /** An alert older than this is no longer news: it is only shown in the panel. */
    static final Duration FRESHNESS = Duration.ofDays(1);

    private final EmailSender sender;
    private final FraudAlertSettings settings;
    private final JdbcTemplate jdbc;
    private final TransactionTemplate transaction;
    private final ReportingProperties reporting;

    FraudAlertNotifier(EmailSender sender, FraudAlertSettings settings, JdbcTemplate jdbc, TransactionTemplate transaction,
                       ReportingProperties reporting) {
        this.sender = sender;
        this.settings = settings;
        this.jdbc = jdbc;
        this.transaction = transaction;
        this.reporting = reporting;
    }

    /**
     * Sends the pending alerts of the current business, if the owner wants them by e-mail and there is a recipient.
     *
     * @param now the moment of the evaluation
     */
    void sendPending(Instant now) {
        Pending pending = transaction.execute(status -> pending(now));
        if (pending == null || pending.alerts().isEmpty() || pending.recipient().isEmpty()) {
            return;
        }
        try {
            sender.send(message(pending));
        } catch (EmailNotConfiguredException | EmailRejectedException | EmailUnavailableException failure) {
            LOG.warn("Fraud alerts not e-mailed yet: {}", failure.getClass().getSimpleName());
            return;
        }
        List<UUID> ids = pending.alerts().stream().map(Alert::id).toList();
        transaction.executeWithoutResult(status -> ids.forEach(id ->
                jdbc.update("UPDATE fraud_alert SET emailed_at = ? WHERE id = ?", Periods.sql(now), id)));
    }

    private Pending pending(Instant now) {
        if (!settings.current().emailEnabled()) {
            return new Pending(List.of(), Optional.empty());
        }
        List<Alert> alerts = jdbc.query("""
                SELECT id, summary, explanation FROM fraud_alert
                WHERE status = 'open' AND emailed_at IS NULL AND detected_at > ?
                ORDER BY detected_at, id""", (row, index) -> new Alert(row.getObject(1, UUID.class), row.getString(2),
                row.getString(3)), Periods.sql(now.minus(FRESHNESS)));
        return new Pending(alerts, recipient());
    }

    private Optional<String> recipient() {
        Optional<String> owner = jdbc.queryForList("SELECT owner_email FROM tenant WHERE owner_email IS NOT NULL",
                String.class).stream().findFirst();
        String fallback = reporting.defaultRecipient();
        return owner.isPresent() ? owner : Optional.ofNullable(fallback).filter(value -> !value.isBlank());
    }

    private static EmailSender.EmailMessage message(Pending pending) {
        List<Alert> alerts = pending.alerts();
        String subject = alerts.size() == 1
                ? "Alerta en tu negocio: " + alerts.get(0).summary()
                : alerts.size() + " alertas nuevas en tu negocio";
        StringBuilder body = new StringBuilder("Las reglas de alertas encontraron algo que conviene revisar.\n\n");
        for (Alert alert : alerts) {
            body.append("• ").append(alert.summary()).append('\n').append(alert.explanation()).append("\n\n");
        }
        body.append("Revísalas en el panel, en «Alertas». Una alerta no prueba nada: es una señal para mirar con calma.\n");
        // The same set of alerts gives the same key, so a retry after a lost answer never sends a second e-mail.
        String key = "fraud-alerts-" + alerts.get(0).id() + "-" + alerts.get(alerts.size() - 1).id();
        return new EmailSender.EmailMessage(pending.recipient().orElseThrow(), subject, body.toString(), key);
    }

    /** What is waiting to be sent, and to whom. */
    private record Pending(List<Alert> alerts, Optional<String> recipient) {
    }

    /** An alert as the e-mail shows it. */
    private record Alert(UUID id, String summary, String explanation) {
    }
}
