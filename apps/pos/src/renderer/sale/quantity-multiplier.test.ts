import { describe, expect, it } from 'vitest';

import type { CatalogProduct } from '../../shared/pos-api';
import { formatMultiplier, multipliedQuantity, readMultiplier } from './quantity-multiplier';

const SCREW: CatalogProduct = { id: 'screw', name: 'Pija 1x1', unit: 'piece', unitPriceE4: 5_000, taxRate: { factor: 'rate', rateBp: 1600 } };
const CABLE: CatalogProduct = { id: 'cable', name: 'Cable', unit: 'meter', unitPriceE4: 125_000, taxRate: { factor: 'rate', rateBp: 1600 } };

describe('readMultiplier (E1-72)', () => {
  it.each([
    ['12', 12_000],
    [' 3 ', 3_000],
    ['2.5', 2_500],
    ['0.125', 125],
  ])('reads %j as %d thousandths', (text, milli) => {
    expect(readMultiplier(text)).toEqual({ status: 'ok', milli });
  });

  it.each(['tornillo', '12a', '', '-3', '1/2'])('leaves %j to be typed as part of a name', (text) => {
    expect(readMultiplier(text)).toEqual({ status: 'not-a-number' });
  });

  it.each([
    ['0', 'mayor que cero'],
    ['1.2345', '3 decimales'],
    ['10000', 'demasiado grande'],
  ])('refuses %j with a message', (text, message) => {
    expect(readMultiplier(text)).toMatchObject({ status: 'invalid', message: expect.stringContaining(message) });
  });
});

describe('multipliedQuantity', () => {
  it('takes whole pieces', () => {
    expect(multipliedQuantity(SCREW, 12_000)).toEqual({ status: 'ok', milli: 12_000 });
  });

  it('refuses part of a piece', () => {
    expect(multipliedQuantity(SCREW, 1_500)).toMatchObject({ status: 'invalid', message: expect.stringContaining('por pieza') });
  });

  it('takes a measured quantity, and asks for confirmation above what a shop sells at once', () => {
    expect(multipliedQuantity(CABLE, 2_500)).toEqual({ status: 'ok', milli: 2_500 });
    expect(multipliedQuantity(CABLE, 150_000)).toEqual({ status: 'confirm', milli: 150_000 });
  });
});

describe('formatMultiplier', () => {
  it.each([
    [12_000, '× 12'],
    [10_000, '× 10'],
    [2_500, '× 2.5'],
    [125, '× 0.125'],
  ])('shows %d as %j', (milli, text) => {
    expect(formatMultiplier(milli)).toBe(text);
  });
});
