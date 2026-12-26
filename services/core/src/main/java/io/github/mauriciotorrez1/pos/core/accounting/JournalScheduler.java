package io.github.mauriciotorrez1.pos.core.accounting;

import io.github.mauriciotorrez1.pos.events.CashCutRecorded;
import io.github.mauriciotorrez1.pos.events.RegisterDataReceived;
import io.github.mauriciotorrez1.pos.tenant.TenantContext;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.context.event.EventListener;
import org.springframework.scheduling.annotation.Async;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.event.TransactionalEventListener;

/**
 * Decides when the automatic entries are generated (ADR 0150). A stored cut generates them right after it commits, on its
 * own thread, and its event waits in the outbox (ADR 0036) until they exist. Any other upload marks the business, and a
 * round every few minutes generates what is missing for the marked ones, such as purchases and supplier payments.
 */
@Component
class JournalScheduler {

    private static final Logger LOG = LoggerFactory.getLogger(JournalScheduler.class);

    private final Set<UUID> pending = ConcurrentHashMap.newKeySet();
    private final JournalGenerator generator;

    JournalScheduler(JournalGenerator generator) {
        this.generator = generator;
    }

    /**
     * Generates the entries of the business of a stored cut.
     *
     * @param event the stored cut
     * @throws EntriesPendingException if an origin could not be posted, to keep the event in the outbox
     */
    @Async
    @TransactionalEventListener
    void on(CashCutRecorded event) {
        JournalGenerator.Result result = TenantContext.callAs(event.tenantId(), generator::generatePending);
        if (result.failed() > 0) {
            throw new EntriesPendingException(event.cutId());
        }
    }

    /**
     * Remembers that a business uploaded something.
     *
     * @param event the batch that arrived
     */
    @EventListener
    void on(RegisterDataReceived event) {
        pending.add(event.tenantId());
    }

    /** Generates the entries of the marked businesses, one at a time; a failure in one never stops the others. */
    @Scheduled(fixedDelayString = "${accounting.generate-every:5m}", initialDelayString = "${accounting.generate-every:5m}")
    void generateForMarkedBusinesses() {
        List<UUID> due = new ArrayList<>(pending);
        pending.removeAll(due);
        for (UUID tenant : due) {
            try {
                JournalGenerator.Result result = TenantContext.callAs(tenant, generator::generatePending);
                if (result.failed() > 0) {
                    pending.add(tenant);
                }
            } catch (RuntimeException failure) {
                pending.add(tenant);
                LOG.warn("Could not generate the entries of a business: {}", failure.getClass().getName());
            }
        }
    }

    /** Some entries of a business are not stored yet; the event stays in the outbox and is offered again. */
    static final class EntriesPendingException extends RuntimeException {

        private static final long serialVersionUID = 1L;

        EntriesPendingException(UUID cutId) {
            super("Entries are pending after cut " + cutId);
        }
    }
}
