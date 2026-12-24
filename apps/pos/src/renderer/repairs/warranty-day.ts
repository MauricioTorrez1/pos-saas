const WARRANTY_DAY_FORMAT = new Intl.DateTimeFormat('es-MX', { dateStyle: 'medium' });

/**
 * Writes the last day of a warranty as the screen shows it.
 *
 * @param day `YYYY-MM-DD`, read at noon so no time zone moves it a day
 * @returns «23 ene 2027»
 */
export function formatWarrantyDay(day: string): string {
  const [year, month, date] = day.split('-').map(Number) as [number, number, number];
  return WARRANTY_DAY_FORMAT.format(new Date(year, month - 1, date, 12));
}
