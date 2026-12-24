import { describe, expect, it } from 'vitest';

import { isCardFolio } from './card-folio';
import { canMoveRepair, formatRepairFolio, isRepairFolio, normalizeRepairPhone, REPAIR_STATUSES, REPAIR_TRANSITIONS, type RepairStatus } from './repairs';

describe('the state machine of a repair (F2-19, ADR 0132)', () => {
  const allowed: Readonly<Record<RepairStatus, readonly RepairStatus[]>> = {
    received: ['diagnosing', 'returned', 'cancelled'],
    diagnosing: ['quoted', 'returned'],
    quoted: ['in_repair', 'returned'],
    in_repair: ['waiting_part', 'ready'],
    waiting_part: ['in_repair'],
    ready: ['delivered'],
    delivered: [],
    returned: [],
    cancelled: [],
  };

  it('allows exactly the transitions of the ADR, the same table the core has', () => {
    for (const from of REPAIR_STATUSES) {
      for (const to of REPAIR_STATUSES) {
        expect(canMoveRepair(from, to), `${from} -> ${to}`).toBe(allowed[from].includes(to));
      }
    }
  });

  it('never goes back to received and the final states lead nowhere', () => {
    expect(REPAIR_STATUSES.some((status) => canMoveRepair(status, 'received'))).toBe(false);
    expect(REPAIR_TRANSITIONS.delivered).toEqual([]);
    expect(REPAIR_TRANSITIONS.returned).toEqual([]);
    expect(REPAIR_TRANSITIONS.cancelled).toEqual([]);
  });
});

describe('the repair folio (F2-17, ADR 0132)', () => {
  it('joins the prefix of the business, the series R, the register and a counter of five digits', () => {
    expect(formatRepairFolio('TLAP', 'C1', 1)).toBe('TLAP-RC1-00001');
    expect(formatRepairFolio('TLAP', 'T1', 99_999)).toBe('TLAP-RT1-99999');
  });

  it('refuses a counter out of range and parts that do not fit', () => {
    expect(() => formatRepairFolio('TLAP', 'C1', 0)).toThrow(RangeError);
    expect(() => formatRepairFolio('TLAP', 'C1', 100_000)).toThrow(RangeError);
    expect(() => formatRepairFolio('tlap', 'C1', 1)).toThrow(RangeError);
    expect(() => formatRepairFolio('TLAP', 'C', 1)).toThrow(RangeError);
  });

  it('never looks like a card folio, so the two series can not collide', () => {
    const folio = formatRepairFolio('TLAP', 'C1', 1);
    expect(isRepairFolio(folio)).toBe(true);
    expect(isCardFolio(folio)).toBe(false);
    expect(isRepairFolio('TLAPC10000001')).toBe(false);
    expect(isRepairFolio('T1-000123')).toBe(false);
  });
});

describe('the phone of a repair', () => {
  it('keeps only the digits and needs ten to fifteen of them', () => {
    expect(normalizeRepairPhone('55 1234-5678')).toBe('5512345678');
    expect(normalizeRepairPhone('+52 1 55 1234 5678')).toBe('5215512345678');
    expect(normalizeRepairPhone('1234-5678')).toBeNull();
    expect(normalizeRepairPhone('1234567890123456')).toBeNull();
  });
});
