import { describe, expect, it } from 'vitest';

import {
  describePackaging,
  formatUnits,
  isFractionalPackaging,
  packagingAmountCents,
  packagingCountLabel,
  packagingUnitPriceE4,
  priceEachE4,
  problemWithPackaging,
  weighPieces,
} from './packaging';

describe('packagings (E1-71)', () => {
  it('spreads its own price over its units, or takes the price of the product', () => {
    expect(packagingUnitPriceE4({ unitsMilli: 100_000, packagePriceCents: 4_500 }, 'piece', 5_000)).toBe(4_500);
    expect(packagingUnitPriceE4({ unitsMilli: 100_000, packagePriceCents: null }, 'piece', 5_000)).toBe(5_000);
  });

  it('says what one package is really charged, a cent away when its units do not divide the price', () => {
    expect(packagingAmountCents({ unitsMilli: 3_000, packagePriceCents: 4_999 }, 'piece', 0)).toBe(4_999);
    expect(packagingAmountCents({ unitsMilli: 100_000, packagePriceCents: null }, 'piece', 5_000)).toBe(5_000);
  });

  it.each([
    [100_000, '1 paquete de 100'],
    [300_000, '3 × Paquete de 100'],
  ])('names %d thousandths as %j', (milli, label) => {
    expect(packagingCountLabel({ name: 'Paquete de 100', unitsMilli: 100_000 }, milli)).toBe(label);
  });

  it('describes a choice with its size and price', () => {
    expect(describePackaging({ name: 'Rollo', unitsMilli: 2_500 }, 'm', 3_125)).toBe('Rollo (2.5 m) · $31.25');
    expect(formatUnits(100_000)).toBe('100');
  });

  it('accepts a package of meters with decimals and refuses one of half a piece', () => {
    expect(problemWithPackaging({ name: 'Rollo', unitsMilli: 2_500, packagePriceCents: null, barcode: null }, 'meter')).toBeNull();
    expect(problemWithPackaging({ name: 'Bolsa', unitsMilli: 2_500, packagePriceCents: null, barcode: null }, 'piece')).toContain('enteras');
  });
});

describe('pieces of a product stocked by the kilo (E1-75)', () => {
  it('knows a piece of 0.012 kg is a part of the kilo, and a package of pieces is not', () => {
    expect(isFractionalPackaging({ unitsMilli: 12 }, 'kilogram')).toBe(true);
    expect(isFractionalPackaging({ unitsMilli: 2_500 }, 'meter')).toBe(false);
    expect(isFractionalPackaging({ unitsMilli: 100_000 }, 'piece')).toBe(false);
  });

  it('spreads $1.00 a piece of 0.012 kg into $83.3333 the kilo, and 25 pieces charge $25.00', () => {
    const piece = { unitsMilli: 12, packagePriceCents: 100 };
    const perKiloE4 = packagingUnitPriceE4(piece, 'kilogram', 600_000);

    expect(perKiloE4).toBe(833_333);
    expect(packagingAmountCents(piece, 'kilogram', 600_000)).toBe(100);
    expect(priceEachE4(perKiloE4, 12)).toBe(10_000);
    expect(packagingCountLabel({ name: 'Pieza', unitsMilli: 12 }, 300)).toBe('25 × Pieza');
    expect(describePackaging({ name: 'Pieza', unitsMilli: 12 }, 'kg', 100)).toBe('Pieza (0.012 kg) · $1.00');
    expect(problemWithPackaging({ name: 'Pieza', unitsMilli: 12, packagePriceCents: 100, barcode: null }, 'kilogram')).toBeNull();
  });

  it('charges a piece without its own price at its weight times the price of the kilo', () => {
    expect(packagingAmountCents({ unitsMilli: 12, packagePriceCents: null }, 'kilogram', 600_000)).toBe(72);
  });

  it.each([
    [1_200, 100, 12, false],
    [1_000, 3, 333, false],
    [350, 100, 4, true],
  ])('weighs %d thousandths of %d pieces as %d each (rough: %s)', (totalMilli, pieces, unitsMilli, isRoughlyRounded) => {
    expect(weighPieces(totalMilli, pieces)).toEqual({ status: 'ok', unitsMilli, isRoughlyRounded });
  });

  it('says a piece lighter than half a gram cannot be counted, and refuses nonsense', () => {
    expect(weighPieces(1, 10)).toEqual({ status: 'too_light' });
    expect(() => weighPieces(0, 10)).toThrow(RangeError);
    expect(() => weighPieces(100, 1.5)).toThrow(RangeError);
  });
});
