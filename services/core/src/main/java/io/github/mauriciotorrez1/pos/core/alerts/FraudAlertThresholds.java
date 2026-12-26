package io.github.mauriciotorrez1.pos.core.alerts;

import java.util.ArrayList;
import java.util.List;

/**
 * What the owner chose for each rule (ADR 0146). The bounds are the ones of the database, so a value refused here is
 * also refused there.
 *
 * @param returnSpikeEnabled       whether the rule of returns runs
 * @param returnSpikeMinCount      fewer returns than this in 7 days never fire
 * @param returnSpikeMultiplierPct how many times the usual weekly returns of the person fire, in percent
 * @param cutShortageEnabled       whether the rule of short cuts runs
 * @param cutShortageMinCents      a cut short by less than this is not a shortage
 * @param cutShortageMinCount      how many short cuts of one person in 14 days fire
 * @param priceDropEnabled         whether the rule of price drops runs
 * @param priceDropMinPct          the drop, in percent of the previous price, that fires without the owner
 * @param offHoursEnabled          whether the rule of unusual hours runs
 * @param offHoursMaxShareBp       an hour with less than this share of the sales is unusual, in basis points
 * @param dailyCap                 at most this many new alerts per business day
 * @param emailEnabled             whether new alerts are sent to the owner e-mail
 */
public record FraudAlertThresholds(
        boolean returnSpikeEnabled, int returnSpikeMinCount, int returnSpikeMultiplierPct,
        boolean cutShortageEnabled, long cutShortageMinCents, int cutShortageMinCount,
        boolean priceDropEnabled, int priceDropMinPct,
        boolean offHoursEnabled, int offHoursMaxShareBp,
        int dailyCap, boolean emailEnabled) {

    /** The defaults of a business that never changed anything. */
    public static final FraudAlertThresholds DEFAULTS =
            new FraudAlertThresholds(true, 3, 300, true, 5_000, 3, true, 30, true, 100, 10, true);

    /**
     * Lists the values that are out of range.
     *
     * @return the name of every field out of its bounds; empty when all are valid
     */
    public List<String> invalidFields() {
        List<String> invalid = new ArrayList<>();
        check(invalid, "returnSpikeMinCount", returnSpikeMinCount, 1, 100);
        check(invalid, "returnSpikeMultiplierPct", returnSpikeMultiplierPct, 150, 2_000);
        check(invalid, "cutShortageMinCents", cutShortageMinCents, 100, 10_000_000);
        check(invalid, "cutShortageMinCount", cutShortageMinCount, 2, 30);
        check(invalid, "priceDropMinPct", priceDropMinPct, 5, 95);
        check(invalid, "offHoursMaxShareBp", offHoursMaxShareBp, 10, 1_000);
        check(invalid, "dailyCap", dailyCap, 1, 100);
        return invalid;
    }

    private static void check(List<String> invalid, String field, long value, long min, long max) {
        if (value < min || value > max) {
            invalid.add(field);
        }
    }
}
