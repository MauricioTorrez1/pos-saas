import { describe, expect, test } from 'vitest';

import { isCouponInForce, normalizeCouponCode, parseCoupon, type CouponDefinition } from './coupon';

const coupon: CouponDefinition = parseCoupon({
  schemaVersion: 1,
  code: 'VERANO10',
  name: 'Verano',
  active: true,
  usage: 'multi_use',
  validFrom: '2027-06-01',
  validUntil: '2027-08-31',
  maxRedemptions: null,
  maxPerBuyer: null,
  benefit: { kind: 'percent_off', percentBp: 1000, minOrderCents: 0 },
});

describe('normalizeCouponCode', () => {
  test.each([
    ['verano10', 'VERANO10'],
    ['  Regalo-7f3k\t', 'REGALO-7F3K'],
    ['VERANO10', 'VERANO10'],
  ])('reads %j as %j', (typed, expected) => {
    expect(normalizeCouponCode(typed)).toBe(expected);
  });

  test('leaves an accented letter as it is, so the code is refused instead of matching another', () => {
    expect(normalizeCouponCode('café')).toBe('CAFé');
  });
});

describe('isCouponInForce', () => {
  test.each([
    ['2027-05-31', false],
    ['2027-06-01', true],
    ['2027-08-31', true],
    ['2027-09-01', false],
  ])('on %s is %s', (day, expected) => {
    expect(isCouponInForce(coupon, day)).toBe(expected);
  });

  test('is never in force while paused', () => {
    expect(isCouponInForce({ ...coupon, active: false }, '2027-07-01')).toBe(false);
  });
});
