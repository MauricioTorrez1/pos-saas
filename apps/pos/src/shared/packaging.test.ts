import { describe, expect, it } from 'vitest';

import { describePackaging, formatUnits, packagingAmountCents, packagingCountLabel, packagingUnitPriceE4, problemWithPackaging } from './packaging';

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
