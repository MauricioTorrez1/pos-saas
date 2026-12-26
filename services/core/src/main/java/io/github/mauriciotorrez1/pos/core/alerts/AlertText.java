package io.github.mauriciotorrez1.pos.core.alerts;

import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.Locale;

/** Formats amounts, days and moments the way the owner reads them in the panel and in the e-mail. */
final class AlertText {

    private static final Locale SPANISH = Locale.forLanguageTag("es-MX");
    private static final DateTimeFormatter DAY = DateTimeFormatter.ofPattern("d 'de' MMMM", SPANISH);
    private static final DateTimeFormatter MOMENT = DateTimeFormatter.ofPattern("dd/MM/yyyy HH:mm", SPANISH);

    private AlertText() {
    }

    /**
     * Formats an amount in pesos.
     *
     * @param cents the amount in cents
     * @return the amount such as {@code $1,240.50}, with a minus sign when negative
     */
    static String money(long cents) {
        long abs = Math.abs(cents);
        String pesos = String.format(Locale.US, "%,d.%02d", abs / 100, abs % 100);
        return (cents < 0 ? "-$" : "$") + pesos;
    }

    /**
     * Formats a day.
     *
     * @param day the day
     * @return the day such as {@code 24 de diciembre}
     */
    static String day(LocalDate day) {
        return DAY.format(day);
    }

    /**
     * Formats a moment in the time zone of the business.
     *
     * @param moment the moment
     * @param zone   the zone of the business
     * @return the moment such as {@code 24/12/2026 23:40}
     */
    static String moment(Instant moment, ZoneId zone) {
        return MOMENT.format(moment.atZone(zone));
    }

    /**
     * Formats a count with its noun in singular or plural.
     *
     * @param count    how many
     * @param singular the noun for one
     * @param plural   the noun for any other count
     * @return such as {@code 1 devolución} or {@code 5 devoluciones}
     */
    static String count(long count, String singular, String plural) {
        return count + " " + (count == 1 ? singular : plural);
    }

    /**
     * Formats a ratio of tenths, such as an average per week.
     *
     * @param numerator   the total
     * @param denominator what it is divided by, more than zero
     * @return the ratio with one decimal, such as {@code 0.5}
     */
    static String tenths(long numerator, long denominator) {
        long tenths = Math.round(numerator * 10.0 / denominator);
        return (tenths / 10) + "." + (tenths % 10);
    }
}
