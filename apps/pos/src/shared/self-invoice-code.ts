const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const CODE_LENGTH = 12;
const LOW_HEX_DIGITS = 15;
const BITS_PER_LETTER = 5n;
const LETTER_MASK = 31n;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

/**
 * Computes the code a ticket prints so its buyer can invoice it in the public portal (F2-01, ADR 0088): the last
 * 60 bits of the sale id in Crockford base 32. The core computes the same code, so the register needs no internet
 * to print it, and those bits are random, so one code does not reveal another.
 *
 * @param saleId the UUIDv7 of the sale
 * @returns twelve letters and digits
 * @throws RangeError if the id is not a UUID
 */
export function selfInvoiceCode(saleId: string): string {
  if (!UUID_PATTERN.test(saleId)) {
    throw new RangeError(`Expected a UUID, got ${saleId}`);
  }
  let bits = BigInt(`0x${saleId.replaceAll('-', '').slice(-LOW_HEX_DIGITS)}`);
  let code = '';
  for (let letter = 0; letter < CODE_LENGTH; letter += 1) {
    code = ALPHABET[Number(bits & LETTER_MASK)]! + code;
    bits >>= BITS_PER_LETTER;
  }
  return code;
}

/**
 * Splits a code in three groups of four, the way the ticket prints it, so it is easier to copy.
 *
 * @param code a code of twelve letters
 * @returns the code as `XXXX-XXXX-XXXX`
 */
export function formatSelfInvoiceCode(code: string): string {
  return `${code.slice(0, 4)}-${code.slice(4, 8)}-${code.slice(8)}`;
}
