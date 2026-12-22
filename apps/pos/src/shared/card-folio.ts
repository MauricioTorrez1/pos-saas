/**
 * The local folio of a card payment (E1-83, ADR 0126): `PPPP` + `RR` + `NNNNNNN`, 13 characters such as `TLAPC10000001`.
 * `PPPP` is the prefix of the business, `RR` the register and `NNNNNNN` a counter of this register, so two registers
 * never give the same folio even without internet. The prefix always has a letter, so it never has 13 digits in a row and can not pass for a card number.
 */

/** Letters or digits of the prefix: always four. */
export const CARD_FOLIO_PREFIX_LENGTH = 4;
/** Characters of the register segment: always two. */
export const CARD_FOLIO_REGISTER_LENGTH = 2;
/** Digits of the counter: up to 9,999,999 card payments per register. */
export const CARD_FOLIO_SEQUENCE_DIGITS = 7;
/** The largest counter the format holds. */
export const MAX_CARD_FOLIO_SEQUENCE = 10 ** CARD_FOLIO_SEQUENCE_DIGITS - 1;
/** The prefix of a business without a name, which a register only has before its first setup. */
export const DEFAULT_CARD_FOLIO_PREFIX = 'CAJA';

// At least one letter, so prefix, register and counter together never make 13 digits in a row (ADR 0028).
const PREFIX_PATTERN = /^(?=[A-Z0-9]*[A-Z])[A-Z0-9]{4}$/u;
const FOLIO_PATTERN = /^[A-Z0-9]{6}[0-9]{7}$/u;
const PADDING = 'X';

/**
 * Removes accents and everything that is not a letter or a digit, in upper case: «Tlapalería» gives «TLAPALERIA».
 *
 * @param text any text
 * @returns only A–Z and 0–9
 */
function lettersAndDigits(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/gu, '');
}

/**
 * Makes the prefix from the name of the business: its first four letters or digits, in upper case, without accents or
 * spaces. «Tlapalería» gives `TLAP`, «Él y Yo» gives `ELYY`, and a name too short is completed with `X` (`ABC` → `ABCX`).
 *
 * @param businessName the name the owner gave the business
 * @returns four characters, or `CAJA` when they would have no letter (a name empty or of digits only)
 */
export function deriveCardFolioPrefix(businessName: string): string {
  const clean = lettersAndDigits(businessName);
  const prefix = clean.slice(0, CARD_FOLIO_PREFIX_LENGTH).padEnd(CARD_FOLIO_PREFIX_LENGTH, PADDING);
  return clean !== '' && PREFIX_PATTERN.test(prefix) ? prefix : DEFAULT_CARD_FOLIO_PREFIX;
}

/**
 * Reads a prefix the owner typed: accents and spaces are dropped and letters go to upper case, as with the name.
 *
 * @param typed what the owner typed, such as «tlap»
 * @returns the prefix, or null if it does not have exactly four letters or digits with at least one letter
 */
export function parseCardFolioPrefix(typed: string): string | null {
  const clean = lettersAndDigits(typed);
  return PREFIX_PATTERN.test(clean) ? clean : null;
}

/**
 * Makes the two characters of the register from its code: the last two letters or digits, padded with `0` on the left.
 * `C1` stays `C1`, `CAJA2` gives `A2` and `7` gives `07`. The codes of the registers of a business must differ in their
 * last two characters, which the ADR documents.
 *
 * @param registerCode the code the core gave the register, or the provisional `T1`
 * @returns two characters
 */
export function cardFolioRegisterSegment(registerCode: string): string {
  const clean = lettersAndDigits(registerCode);
  return clean.slice(-CARD_FOLIO_REGISTER_LENGTH).padStart(CARD_FOLIO_REGISTER_LENGTH, '0');
}

/**
 * Writes a local folio.
 *
 * @param prefix the four characters of the business
 * @param registerSegment the two characters of the register
 * @param sequence the counter of this register, from 1
 * @returns the 13 characters, such as `TLAPC10000001`
 * @throws RangeError if a part does not fit the format, or the counter ran out
 */
export function formatCardFolio(prefix: string, registerSegment: string, sequence: number): string {
  if (!PREFIX_PATTERN.test(prefix) || !/^[A-Z0-9]{2}$/u.test(registerSegment)) {
    throw new RangeError(`Invalid card folio prefix "${prefix}" or register "${registerSegment}"`);
  }
  if (!Number.isSafeInteger(sequence) || sequence < 1 || sequence > MAX_CARD_FOLIO_SEQUENCE) {
    throw new RangeError(`The card folio counter must be between 1 and ${MAX_CARD_FOLIO_SEQUENCE}, got ${sequence}`);
  }
  return `${prefix}${registerSegment}${String(sequence).padStart(CARD_FOLIO_SEQUENCE_DIGITS, '0')}`;
}

/**
 * Tells whether a text is a local folio.
 *
 * @param text the text to check
 * @returns true for 13 characters in the format
 */
export function isCardFolio(text: string): boolean {
  return FOLIO_PATTERN.test(text);
}
