import { describe, expect, it } from 'vitest';

import { cardFolioRegisterSegment, deriveCardFolioPrefix, formatCardFolio, isCardFolio, MAX_CARD_FOLIO_SEQUENCE, parseCardFolioPrefix } from './card-folio';

describe('deriveCardFolioPrefix (E1-83)', () => {
  it('takes the first four letters of the business, in upper case and without accents or spaces', () => {
    expect(deriveCardFolioPrefix('Tlapalería')).toBe('TLAP');
    expect(deriveCardFolioPrefix('Tlapalería Torres')).toBe('TLAP');
    expect(deriveCardFolioPrefix('Él y Yo')).toBe('ELYY');
    expect(deriveCardFolioPrefix('  Ñandú 24 ')).toBe('NAND');
    expect(deriveCardFolioPrefix('3 Hermanos')).toBe('3HER');
  });

  it('completes a short name with X, and a business without a name gets CAJA', () => {
    expect(deriveCardFolioPrefix('Abc')).toBe('ABCX');
    expect(deriveCardFolioPrefix('')).toBe('CAJA');
    expect(deriveCardFolioPrefix(' — ')).toBe('CAJA');
    expect(deriveCardFolioPrefix('1234 Ferretería')).toBe('CAJA');
    expect(deriveCardFolioPrefix('12')).toBe('12XX');
  });
});

describe('parseCardFolioPrefix (E1-83)', () => {
  it('reads what the owner typed the same way as the name', () => {
    expect(parseCardFolioPrefix('torr')).toBe('TORR');
    expect(parseCardFolioPrefix(' Ñu 2a ')).toBe('NU2A');
  });

  it('refuses anything that is not exactly four letters or digits', () => {
    expect(parseCardFolioPrefix('ab')).toBeNull();
    expect(parseCardFolioPrefix('TLAPA')).toBeNull();
    expect(parseCardFolioPrefix('')).toBeNull();
    expect(parseCardFolioPrefix('2024')).toBeNull();
  });
});

describe('cardFolioRegisterSegment (E1-83)', () => {
  it('takes the last two characters of the register code, padded with 0', () => {
    expect(cardFolioRegisterSegment('C1')).toBe('C1');
    expect(cardFolioRegisterSegment('T1')).toBe('T1');
    expect(cardFolioRegisterSegment('CAJA2')).toBe('A2');
    expect(cardFolioRegisterSegment('7')).toBe('07');
    expect(cardFolioRegisterSegment('c-12')).toBe('12');
  });
});

describe('formatCardFolio (E1-83)', () => {
  it('writes 13 characters: prefix, register and a seven-digit counter', () => {
    const folio = formatCardFolio('TLAP', 'C1', 1);
    expect(folio).toBe('TLAPC10000001');
    expect(folio).toHaveLength(13);
    expect(formatCardFolio('TLAP', 'C1', MAX_CARD_FOLIO_SEQUENCE)).toBe('TLAPC19999999');
    expect(isCardFolio(folio)).toBe(true);
  });

  it('never has 13 digits in a row, so it can not pass for a card number', () => {
    expect(formatCardFolio('TLAP', '12', 1234567)).not.toMatch(/[0-9]{13}/u);
    expect(formatCardFolio('123A', '45', 1234567)).not.toMatch(/[0-9]{13}/u);
    expect(() => formatCardFolio('1234', '56', 1234567)).toThrow(RangeError);
  });

  it('refuses a part out of format and a counter out of range', () => {
    expect(() => formatCardFolio('tlap', 'C1', 1)).toThrow(RangeError);
    expect(() => formatCardFolio('TLAP', 'C', 1)).toThrow(RangeError);
    expect(() => formatCardFolio('TLAP', 'C1', 0)).toThrow(RangeError);
    expect(() => formatCardFolio('TLAP', 'C1', MAX_CARD_FOLIO_SEQUENCE + 1)).toThrow(RangeError);
    expect(() => formatCardFolio('TLAP', 'C1', 1.5)).toThrow(RangeError);
  });

  it('tells a local folio from other text', () => {
    expect(isCardFolio('TLAPC1000000')).toBe(false);
    expect(isCardFolio('TLAPC1000000A')).toBe(false);
    expect(isCardFolio('tlapc10000001')).toBe(false);
  });
});
