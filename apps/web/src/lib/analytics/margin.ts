/**
 * The owner's minimum margin (ADR 0136): stored in the core as whole basis points (1500 = 15 %), typed by the owner as
 * a percentage with up to two decimals. The text is parsed digit by digit, never through a float.
 */
/** 15 %, what a business that never chose one uses. */
export const DEFAULT_MIN_MARGIN_BP = 1_500;
/** 90 %: the core and the analytics service refuse more. */
export const MAX_MIN_MARGIN_BP = 9_000;

const PERCENT_TEXT = /^(\d{1,2})(?:[.,](\d{1,2}))?$/;

/**
 * Reads a percentage typed by the owner, such as `15`, `17.5` or `12,25`.
 *
 * @param text - What the owner typed, with or without the `%` sign.
 * @returns The basis points, or `null` when the text is not a percentage between 0 and 90 with two decimals at most.
 */
export function parsePercentToBasisPoints(text: string): number | null {
  const match = PERCENT_TEXT.exec(text.trim().replace(/\s*%$/, ''));
  if (!match) {
    return null;
  }
  const whole = Number(match[1]);
  const fraction = Number((match[2] ?? '').padEnd(2, '0'));
  const basisPoints = whole * 100 + fraction;
  return basisPoints <= MAX_MIN_MARGIN_BP ? basisPoints : null;
}

/**
 * Writes basis points as a percentage, without trailing zeros: 1500 → `15 %`, 1750 → `17.5 %`, 1234 → `12.34 %`.
 *
 * @param basisPoints - Whole basis points; may be negative for a margin below zero.
 */
export function formatBasisPoints(basisPoints: number): string {
  const sign = basisPoints < 0 ? '-' : '';
  const absolute = Math.abs(Math.trunc(basisPoints));
  const fraction = String(absolute % 100).padStart(2, '0').replace(/0+$/, '');
  return `${sign}${Math.trunc(absolute / 100)}${fraction ? `.${fraction}` : ''} %`;
}

/**
 * Writes basis points as the text of the margin field: 1500 → `15`, 1750 → `17.5`.
 *
 * @param basisPoints - Whole basis points.
 */
export function basisPointsToPercentText(basisPoints: number): string {
  return formatBasisPoints(basisPoints).replace(' %', '');
}
