import { isBusinessDate, PromotionError } from './promotion-rule';

// Seconds are required and the offset stays within ±14:59, the domain Java parses too, so both refuse the same moments.
const MOMENT = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T([01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9](\.[0-9]{1,3})?(Z|[+-](0[0-9]|1[0-4]):[0-5][0-9])$/;
// A region such as America/Mexico_City. Fixed offsets and abbreviations are refused, as in Java.
const REGION_ZONE = /^[A-Za-z]+(\/[A-Za-z0-9_+-]+)+$/;

/**
 * Builds the reader of business days for a time zone, refusing one that Java would refuse: Intl reads
 * `america/mexico_city` as Mexico City, but Java does not, so a name must come back exactly as it was written.
 */
function dayFormatter(timeZone: string): Intl.DateTimeFormat {
  if (!REGION_ZONE.test(timeZone)) {
    throw new PromotionError('invalid_time_zone', `${timeZone} is not a region time zone such as America/Mexico_City`);
  }
  let formatter: Intl.DateTimeFormat;
  try {
    formatter = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
  } catch {
    throw new PromotionError('invalid_time_zone', `${timeZone} is not a time zone this register knows`);
  }
  if (formatter.resolvedOptions().timeZone !== timeZone) {
    throw new PromotionError('invalid_time_zone', `${timeZone} is not written as its time zone is named`);
  }
  return formatter;
}

/**
 * The business day of a moment in the time zone of the business, which decides whether a rule is in force (ADR 0141).
 * Mexico City has kept UTC-6 all year since 2022, so 05:30 UTC on June 1 is still May 31 there.
 *
 * @param at - The moment, ISO 8601 with seconds and `Z` or an offset: `2027-06-01T05:30:00Z`.
 * @param timeZone - An IANA region: `America/Mexico_City`.
 * @returns The day, `YYYY-MM-DD`.
 * @throws {PromotionError} `invalid_moment` or `invalid_time_zone`.
 */
export function businessDateOf(at: string, timeZone: string): string {
  const formatter = dayFormatter(timeZone);
  const millis = MOMENT.test(at) && isBusinessDate(at.slice(0, 10)) ? Date.parse(at) : Number.NaN;
  if (Number.isNaN(millis)) {
    throw new PromotionError('invalid_moment', `${at} is not a moment with its offset`);
  }
  const parts = Object.fromEntries(formatter.formatToParts(new Date(millis)).map((part) => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}
