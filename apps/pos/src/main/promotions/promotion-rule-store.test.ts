import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { evaluatePromotions } from '../../shared/promotions';
import { LocalStore } from '../local-store/local-store';
import { ChangeApplier } from '../sync/change-applier';
import { parsePullResponse, type PullPage } from '../sync/pull-protocol';
import { SyncProtocolError } from '../sync/sync-protocol';
import { readStoredPromotionRules } from './promotion-rule-store';

const TENANT = 'tenant-a';
const OTHER_TENANT = 'tenant-b';
const RULE = '0194f000-0000-7000-8000-000000000301';
const LATER_RULE = '0194f000-0000-7000-8000-000000000302';
const HAMMER = '0194f000-0000-7000-8000-0000000000a1';

const TEN_PERCENT = {
  schemaVersion: 1,
  name: '10% en martillos',
  active: true,
  priority: 10,
  stackable: false,
  validFrom: null,
  validUntil: null,
  target: { kind: 'products', productIds: [HAMMER] },
  condition: { minQuantityMilli: 0 },
  action: { type: 'percent_off', percentBp: 1000 },
};

let directory: string;
let store: LocalStore;
let applier: ChangeApplier;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'promotion-rules-'));
  store = LocalStore.open({ path: join(directory, 'pos.db'), appVersion: '1.0.0' });
  applier = new ChangeApplier(store, TENANT);
});

afterEach(() => {
  store.close();
  rmSync(directory, { recursive: true, force: true });
});

/** A page from the core, read through the same parser the pull uses. */
function pageOf(...changes: object[]): PullPage {
  const numbered = changes.map((change, index) => ({ seq: index + 1, schemaVersion: 1, changedAt: '2027-05-15T18:00:00.000Z', ...change }));
  return parsePullResponse({ changes: numbered, nextCursor: String(numbered.length), hasMore: false });
}

function ruleChange(id: string, revision: number, definition: object): object {
  return { entityType: 'promotion_rule', entityId: id, deleted: false, payload: { revision, definition } };
}

const HAMMER_LINE = {
  lineId: '0194f000-0000-7000-9000-000000000001',
  productId: HAMMER,
  categoryCode: null,
  brand: null,
  unitPriceE4: 2_500_000,
  quantity: { milli: 1000, unit: 'piece' as const },
};

describe('promotion rules from the core', () => {
  it('stores a rule that the evaluator then applies without internet', () => {
    const outcome = applier.apply(pageOf(ruleChange(RULE, 1, TEN_PERCENT)));

    const rules = readStoredPromotionRules(store, TENANT);
    const result = evaluatePromotions(rules, [HAMMER_LINE], { at: '2027-05-15T18:00:00Z', timeZone: 'America/Mexico_City' });

    expect(outcome.promotionRulesChanged).toBe(1);
    expect(rules).toEqual([{ id: RULE, revision: 1, definition: TEN_PERCENT }]);
    expect(result.lines[0]).toMatchObject({ ruleId: RULE, discountCents: 2500, amountCents: 22500 });
  });

  it('keeps the newest revision, so an older copy or the same page twice changes nothing', () => {
    applier.apply(pageOf(ruleChange(RULE, 2, { ...TEN_PERCENT, priority: 20 })));
    const older = applier.apply(pageOf(ruleChange(RULE, 1, TEN_PERCENT)));
    const same = applier.apply(pageOf(ruleChange(RULE, 2, TEN_PERCENT)));

    expect(older.promotionRulesChanged).toBe(0);
    expect(same.promotionRulesChanged).toBe(0);
    expect(readStoredPromotionRules(store, TENANT)).toEqual([{ id: RULE, revision: 2, definition: { ...TEN_PERCENT, priority: 20 } }]);
  });

  it('removes a rule the core deleted', () => {
    applier.apply(pageOf(ruleChange(RULE, 1, TEN_PERCENT)));
    const outcome = applier.apply(pageOf(ruleChange(RULE, 1, TEN_PERCENT), { entityType: 'promotion_rule', entityId: RULE, deleted: true }));

    expect(outcome.promotionRulesChanged).toBe(1);
    expect(readStoredPromotionRules(store, TENANT)).toEqual([]);
  });

  it('keeps a rule of a later version without stopping the pull, and the evaluator skips it', () => {
    const later = { ...TEN_PERCENT, schemaVersion: 3, couponCode: 'MAYO' };
    applier.apply(pageOf(ruleChange(LATER_RULE, 1, later)));

    const result = evaluatePromotions(readStoredPromotionRules(store, TENANT), [HAMMER_LINE], {
      at: '2027-05-15T18:00:00Z',
      timeZone: 'America/Mexico_City',
    });

    expect(applier.currentCursor()).toBe('1');
    expect(result.skippedRuleIds).toEqual([LATER_RULE]);
    expect(result.totalDiscountCents).toBe(0);
  });

  it('reads only the rules of its own business', () => {
    new ChangeApplier(store, OTHER_TENANT).apply(pageOf(ruleChange(RULE, 1, TEN_PERCENT)));

    expect(readStoredPromotionRules(store, TENANT)).toEqual([]);
  });

  it.each([
    ['a rule with no revision', { payload: { definition: TEN_PERCENT } }],
    ['a definition that is not an object', { payload: { revision: 1, definition: '10%' } }],
    ['a payload with another field', { payload: { revision: 1, definition: TEN_PERCENT, name: 'x' } }],
  ])('refuses the page before applying anything: %s', (_name, change) => {
    expect(() => pageOf({ ...ruleChange(RULE, 1, TEN_PERCENT), ...change })).toThrow(SyncProtocolError);
  });
});
