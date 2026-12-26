package io.github.mauriciotorrez1.pos.core.alerts;

import java.time.Instant;
import java.time.LocalDate;
import java.time.OffsetDateTime;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.time.temporal.IsoFields;

/** The periods the rules group their findings by, in the time zone of the business. */
final class Periods {

    private Periods() {
    }

    /**
     * Returns the ISO week of a moment, so a weekly finding is stored once per week.
     *
     * @param moment the moment
     * @param zone   the zone of the business
     * @return such as {@code 2026-W52}
     */
    static String isoWeek(Instant moment, ZoneId zone) {
        LocalDate day = LocalDate.ofInstant(moment, zone);
        return day.get(IsoFields.WEEK_BASED_YEAR) + "-W" + String.format("%02d", day.get(IsoFields.WEEK_OF_WEEK_BASED_YEAR));
    }

    /**
     * Converts a moment to the type the PostgreSQL driver binds as {@code timestamptz}.
     *
     * @param moment the moment
     * @return the same moment in UTC
     */
    static OffsetDateTime sql(Instant moment) {
        return OffsetDateTime.ofInstant(moment, ZoneOffset.UTC);
    }
}
