package io.github.mauriciotorrez1.pos.core.alerts;

import io.github.mauriciotorrez1.pos.events.RegisterDataReceived;
import io.github.mauriciotorrez1.pos.tenant.TenantContext;
import java.time.Clock;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.context.event.EventListener;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

/**
 * Evaluates the fraud alerts of every business whose registers uploaded something since the last round (ADR 0146).
 * The rules only read what the registers upload, so a business with nothing new has nothing new to find. The list of
 * businesses lives in memory: after a restart the next batch of each register adds its business again.
 */
@Component
class FraudAlertScheduler {

    private static final Logger LOG = LoggerFactory.getLogger(FraudAlertScheduler.class);

    private final Set<UUID> pending = ConcurrentHashMap.newKeySet();
    private final FraudAlertEngine engine;
    private final Clock clock;

    FraudAlertScheduler(FraudAlertEngine engine, Clock clock) {
        this.engine = engine;
        this.clock = clock;
    }

    /**
     * Remembers that a business has new data.
     *
     * @param event the batch that arrived
     */
    @EventListener
    void on(RegisterDataReceived event) {
        pending.add(event.tenantId());
    }

    /** Evaluates the businesses with new data, one at a time; a failure in one never stops the others. */
    @Scheduled(fixedDelayString = "${fraud-alerts.evaluate-every:10m}", initialDelayString = "${fraud-alerts.evaluate-every:10m}")
    void evaluatePending() {
        List<UUID> due = new ArrayList<>(pending);
        pending.removeAll(due);
        for (UUID tenant : due) {
            try {
                TenantContext.runAs(tenant, () -> engine.evaluate(clock.instant()));
            } catch (RuntimeException failure) {
                pending.add(tenant);
                LOG.warn("Could not evaluate the fraud alerts of a business: {}", failure.getClass().getName());
            }
        }
    }

    /**
     * Tells whether a business waits for the next round.
     *
     * @param tenant the business
     * @return {@code true} if it has new data not evaluated yet
     */
    boolean isPending(UUID tenant) {
        return pending.contains(tenant);
    }
}
