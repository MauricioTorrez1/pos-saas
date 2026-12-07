const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const CODE_LENGTH = 12;

/**
 * Reads the self-invoicing code of a ticket as a person typed it (ADR 0091): case, spaces and dashes do not matter,
 * and O, I and L are read as the digits they look like, as Crockford base 32 does. The core applies the same rule.
 *
 * @param typed the code as typed or read from the QR
 * @returns the twelve-letter code, or null when the text cannot be one
 */
export function normalizeTicketCode(typed: string): string | null {
  const compact = typed.replace(/[\s-]/gu, '').toUpperCase().replaceAll('O', '0').replaceAll('I', '1').replaceAll('L', '1');
  if (compact.length !== CODE_LENGTH || [...compact].some((letter) => !ALPHABET.includes(letter))) {
    return null;
  }
  return compact;
}

/**
 * Reads a total in pesos as the ticket prints it, such as `$1,234.50`.
 *
 * @param typed the total as typed
 * @returns the total in cents, or null when it is not an amount with at most two decimals
 */
export function parseTotalCents(typed: string): number | null {
  const compact = typed.replace(/[\s$,]/gu, '');
  const match = /^(\d{1,9})(?:\.(\d{1,2}))?$/u.exec(compact);
  if (!match) {
    return null;
  }
  const cents = Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
  return cents > 0 ? cents : null;
}
