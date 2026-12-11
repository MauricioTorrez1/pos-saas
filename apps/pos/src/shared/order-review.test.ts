import { describe, expect, it } from 'vitest';

import {
  DEFAULT_ORDER_REVIEW_SCHEDULE,
  isOrderReviewSchedule,
  normalizeSchedule,
  reviewScopeOn,
  shouldOfferReview,
  weekdayOf,
  type OrderReviewSchedule,
  type OrderReviewStatus,
} from './order-review';

const MONDAYS: OrderReviewSchedule = { weekdays: [1], supplierDays: [{ supplierId: 'north', weekdays: [4, 1] }], audience: 'owner', moment: 'cash_open' };

function status(overrides: Partial<OrderReviewStatus> = {}): OrderReviewStatus {
  return { day: '2026-12-14', weekday: 1, schedule: MONDAYS, scope: { kind: 'all' }, finished: false, pendingCount: 3, answeredCount: 0, ...overrides };
}

describe('the schedule of the order-day review (E1-70)', () => {
  it('reads the day of the week from the date alone', () => {
    expect(weekdayOf('2026-12-14')).toBe(1);
    expect(weekdayOf('2026-12-13')).toBe(0);
    expect(weekdayOf('2026-12-19')).toBe(6);
    expect(() => weekdayOf('14/12/2026')).toThrow(RangeError);
  });

  it('reviews everything on a day of every supplier, and only the products of a supplier on its own day', () => {
    expect(reviewScopeOn(MONDAYS, 1)).toEqual({ kind: 'all' });
    expect(reviewScopeOn(MONDAYS, 4)).toEqual({ kind: 'suppliers', supplierIds: ['north'] });
    expect(reviewScopeOn(MONDAYS, 2)).toBeNull();
    expect(reviewScopeOn(DEFAULT_ORDER_REVIEW_SCHEDULE, 1)).toBeNull();
  });

  it('accepts only well formed schedules and tidies them', () => {
    expect(isOrderReviewSchedule(MONDAYS)).toBe(true);
    expect(isOrderReviewSchedule({ ...MONDAYS, weekdays: [7] })).toBe(false);
    expect(isOrderReviewSchedule({ ...MONDAYS, weekdays: [1, 1] })).toBe(false);
    expect(isOrderReviewSchedule({ ...MONDAYS, audience: 'admin' })).toBe(false);
    expect(isOrderReviewSchedule('Monday')).toBe(false);
    expect(normalizeSchedule({ ...MONDAYS, weekdays: [5, 1], supplierDays: [{ supplierId: 'x', weekdays: [] }, ...MONDAYS.supplierDays] })).toEqual({
      ...MONDAYS,
      weekdays: [1, 5],
      supplierDays: [{ supplierId: 'north', weekdays: [1, 4] }],
    });
  });

  it('offers the review once the chosen moment arrives, to the people it asks, until it is finished', () => {
    expect(shouldOfferReview({ status: status(), role: 'owner', isCashOpen: true })).toBe(true);
    expect(shouldOfferReview({ status: status(), role: 'owner', isCashOpen: false })).toBe(false);
    expect(shouldOfferReview({ status: status({ schedule: { ...MONDAYS, moment: 'sign_in' } }), role: 'owner', isCashOpen: false })).toBe(true);
    expect(shouldOfferReview({ status: status(), role: 'cashier', isCashOpen: true })).toBe(false);
    expect(shouldOfferReview({ status: status({ schedule: { ...MONDAYS, audience: 'everyone' } }), role: 'cashier', isCashOpen: true })).toBe(true);
    expect(shouldOfferReview({ status: status({ finished: true }), role: 'owner', isCashOpen: true })).toBe(false);
    expect(shouldOfferReview({ status: status({ pendingCount: 0 }), role: 'owner', isCashOpen: true })).toBe(false);
    expect(shouldOfferReview({ status: status({ scope: null }), role: 'owner', isCashOpen: true })).toBe(false);
  });
});
