package io.github.mauriciotorrez1.pos.core.alerts;

import java.time.Instant;
import java.time.ZoneId;
import java.util.List;

/** One rule of ADR 0146: it reads the data of the current business and says what looks unusual. */
interface FraudRule {

    /**
     * Returns which rule this is.
     *
     * @return the rule
     */
    FraudRuleKind kind();

    /**
     * Tells whether the owner left the rule on.
     *
     * @param thresholds the thresholds of the business
     * @return {@code true} when it must run
     */
    boolean enabled(FraudAlertThresholds thresholds);

    /**
     * Looks for unusual patterns. Runs in a transaction of the current business and changes nothing.
     *
     * @param context when it runs, in which zone, with which thresholds and people
     * @return what it found; empty when nothing is unusual or there is not enough data to compare yet
     */
    List<AlertCandidate> find(Context context);

    /**
     * What a rule needs to run.
     *
     * @param now        the moment of the evaluation
     * @param zone       the time zone of the business
     * @param thresholds the thresholds of the business
     * @param staff      the people of the business
     */
    record Context(Instant now, ZoneId zone, FraudAlertThresholds thresholds, StaffNames.Directory staff) {
    }
}
