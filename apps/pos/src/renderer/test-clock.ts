import { vi } from 'vitest';

/** 01:40 UTC on the 28th: still the evening of the 27th in Mexico, already the 28th for a PC on UTC. */
export const LATE_EVENING_IN_MEXICO = new Date('2026-12-28T01:40:00Z');

/** The day of the business at {@link LATE_EVENING_IN_MEXICO}. */
export const BUSINESS_DAY_OF_LATE_EVENING = '2026-12-27';

/**
 * Freezes the clock at {@link LATE_EVENING_IN_MEXICO} and puts the PC on UTC, the case where the date of the PC and the
 * day of the business disagree. Node reads `TZ` again when it changes, so the local date methods follow at once.
 *
 * @returns a function that gives back the real clock and the time zone of the PC
 */
export function onAPcInUtcLateInTheEvening(): () => void {
  // Deleting TZ afterwards would not bring the zone of the system back, so the zone it resolved to is written back.
  const zone = process.env.TZ ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  process.env.TZ = 'UTC';
  vi.useFakeTimers({ now: LATE_EVENING_IN_MEXICO, toFake: ['Date'] });
  return () => {
    vi.useRealTimers();
    process.env.TZ = zone;
  };
}
