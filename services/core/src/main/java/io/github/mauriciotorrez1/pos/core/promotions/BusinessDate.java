package io.github.mauriciotorrez1.pos.core.promotions;

import java.time.DateTimeException;
import java.time.LocalDate;
import java.time.OffsetDateTime;
import java.time.ZoneId;
import java.util.regex.Pattern;

/**
 * The business day of a moment in the time zone of the business, which decides whether a rule is in force (ADR 0141).
 * It accepts exactly the moments and time zones that {@code business-date.ts} accepts in the register.
 */
public final class BusinessDate {

    // Seconds are required and the offset stays within ±14:59, the domain JavaScript reads the same way.
    private static final Pattern MOMENT = Pattern.compile("^[0-9]{4}-[0-9]{2}-[0-9]{2}T([01][0-9]|2[0-3]):[0-5][0-9]"
            + ":[0-5][0-9](\\.[0-9]{1,3})?(Z|[+-](0[0-9]|1[0-4]):[0-5][0-9])$");
    // A region such as America/Mexico_City. Fixed offsets and abbreviations are refused, as in the register.
    private static final Pattern REGION_ZONE = Pattern.compile("^[A-Za-z]+(/[A-Za-z0-9_+-]+)+$");

    private BusinessDate() {
    }

    /**
     * Finds the business day of a moment.
     *
     * @param at       ISO 8601 with seconds and {@code Z} or an offset: {@code 2027-06-01T05:30:00Z}
     * @param timeZone an IANA region, written as it is named: {@code America/Mexico_City}
     * @return the day there: 2027-05-31 for the example, because Mexico City keeps UTC-6 all year since 2022
     * @throws PromotionException {@code invalid_time_zone} or {@code invalid_moment}
     */
    public static LocalDate of(String at, String timeZone) {
        ZoneId zone = zone(timeZone);
        if (at == null || !MOMENT.matcher(at).matches() || PromotionRuleParser.businessDate(at.substring(0, 10)) == null) {
            throw new PromotionException(PromotionErrorCode.INVALID_MOMENT, at + " is not a moment with its offset");
        }
        try {
            return OffsetDateTime.parse(at).atZoneSameInstant(zone).toLocalDate();
        } catch (DateTimeException unreadable) {
            throw new PromotionException(PromotionErrorCode.INVALID_MOMENT, at + " is not a moment with its offset");
        }
    }

    private static ZoneId zone(String timeZone) {
        if (timeZone == null || !REGION_ZONE.matcher(timeZone).matches()) {
            throw new PromotionException(PromotionErrorCode.INVALID_TIME_ZONE,
                    timeZone + " is not a region time zone such as America/Mexico_City");
        }
        try {
            return ZoneId.of(timeZone);
        } catch (DateTimeException unknown) {
            throw new PromotionException(PromotionErrorCode.INVALID_TIME_ZONE, timeZone + " is not a time zone this core knows");
        }
    }
}
