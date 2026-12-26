import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { ClaimCouponResult, HeldCoupon } from '../../shared/pos-api';
import { couponPromotionRule, parseCoupon, type PromotionRuleRecord } from '../../shared/promotions';
import { CashSessionStore } from '../cash/cash-session-store';
import { LocalStore } from '../local-store/local-store';
import { ProductCatalog } from '../local-store/product-catalog';
import { SaleStore } from '../local-store/sale-store';
import { CouponUnreachableError, parseClaim, type CouponClaimAnswer, type CouponClient } from '../promotions/coupon-client';
import { CouponDesk, COUPON_REFUSAL_MESSAGES, OFFLINE_VALIDITY_MS } from '../promotions/coupon-desk';
import { uuidV7 } from '../uuid-v7';
import { PendingSales } from './pending-sales';

const TENANT = 'tenant-a';
const COUPON_ID = '0194f000-0000-7000-8000-00000000c001';
/** A brush of $50.00 with VAT included. */
const BRUSH_PRICE_E4 = 500_000;
const NOW = new Date('2027-05-15T18:00:00.000Z');

const TEN_PERCENT = {
  schemaVersion: 1,
  code: 'VERANO10',
  name: 'Verano 10%',
  active: true,
  usage: 'multi_use',
  validFrom: null,
  validUntil: null,
  maxRedemptions: null,
  maxPerBuyer: null,
  benefit: { kind: 'percent_off', percentBp: 1000, minOrderCents: 0 },
} as const;

const ONE_USE = { ...TEN_PERCENT, code: 'REGALO', name: 'Regalo', usage: 'single_use' } as const;

type Answer = (request: { readonly redemptionId: string; readonly code: string }) => CouponClaimAnswer;

/** A core that answers what the test says, or cannot be reached. */
class FakeCore implements CouponClient {
  answer: Answer | 'down' = 'down';
  readonly claims: { redemptionId: string; code: string; customerId?: string }[] = [];
  readonly releases: string[] = [];

  async claim(request: { readonly redemptionId: string; readonly code: string; readonly customerId?: string }): Promise<CouponClaimAnswer> {
    this.claims.push({ ...request });
    if (this.answer === 'down') {
      throw new CouponUnreachableError('The core could not be reached');
    }
    return this.answer(request);
  }

  async release(redemptionId: string): Promise<void> {
    this.releases.push(redemptionId);
  }
}

/** What the core answers to a claim of a coupon, as `POST /coupons/redemptions` would. */
function claimed(definition: object, options: { unlockedRuleIds?: string[]; offlineAllowed?: boolean } = {}): Answer {
  return ({ redemptionId }) => {
    const coupon = parseCoupon(definition);
    const synthetic = couponPromotionRule(COUPON_ID, coupon);
    return {
      status: 'claimed',
      claim: parseClaim(
        {
          redemptionId,
          expiresAt: '2027-05-15T18:30:00Z',
          coupon: { id: COUPON_ID, revision: 1, definition },
          rules: synthetic === null ? [] : [{ ...synthetic, revision: 1 }],
          unlockedRuleIds: options.unlockedRuleIds ?? [],
          offlineAllowed: options.offlineAllowed ?? true,
        },
        redemptionId,
      ),
    };
  };
}

let directory: string;
let store: LocalStore;
let sales: SaleStore;
let core: FakeCore;
let now: Date;
let desk: CouponDesk;
let rules: PromotionRuleRecord[];
let pendingSales: PendingSales;
let brush: string;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'pending-coupons-'));
  store = LocalStore.open({ path: join(directory, 'pos.db'), appVersion: '1.0.0' });
  sales = new SaleStore(store, TENANT);
  const cashSessionId = new CashSessionStore(store, TENANT).open(uuidV7(), 0);
  core = new FakeCore();
  now = NOW;
  desk = new CouponDesk(store, TENANT, () => core, () => now);
  rules = [];
  pendingSales = new PendingSales(
    new ProductCatalog(store, TENANT),
    sales,
    () => ({ cashierId: uuidV7(), cashSessionId }),
    null,
    null,
    null,
    { rules: () => rules, failed: () => undefined },
    null,
    desk,
  );
  brush = addProduct('Brocha de 4"', BRUSH_PRICE_E4);
});

afterEach(() => {
  store.close();
  rmSync(directory, { recursive: true, force: true });
});

function addProduct(name: string, unitPriceE4: number): string {
  const id = uuidV7();
  store.transaction((connection) => {
    connection
      .prepare(
        `INSERT INTO product (id, tenant_id, name, base_unit, unit_price_e4, tax_factor, tax_rate_bp)
         VALUES (?, ?, ?, 'piece', ?, 'rate', 1600)`,
      )
      .run(id, TENANT, name, unitPriceE4);
  });
  return id;
}

function rowsOf(sql: string): Record<string, unknown>[] {
  return store.prepare(sql).all() as Record<string, unknown>[];
}

function heldOf(result: ClaimCouponResult): HeldCoupon {
  if (result.status !== 'held') {
    throw new Error(`Expected a held coupon, got ${result.reason}`);
  }
  return result.coupon;
}

function saveThreeBrushes(expectedTotalCents: number, couponRedemptionId?: string): ReturnType<PendingSales['save']> {
  return pendingSales.save({
    idempotencyKey: crypto.randomUUID(),
    lines: [{ productId: brush, quantityMilli: 3000 }],
    expectedTotalCents,
    ...(couponRedemptionId === undefined ? {} : { couponRedemptionId }),
  });
}

/** Leaves the copy of a coupon as if the core had validated it some time ago. */
async function validateOnline(definition: object, at: Date = NOW): Promise<void> {
  core.answer = claimed(definition);
  now = at;
  await desk.release(heldOf(await desk.claim({ code: (definition as { code: string }).code })).redemptionId);
  core.answer = 'down';
  now = NOW;
}

describe('coupons at checkout (F3-15)', () => {
  it('takes 10% off with a coupon held online and tells the core which use it was', async () => {
    core.answer = claimed(TEN_PERCENT);
    const coupon = heldOf(await desk.claim({ code: '  verano10 ' }));

    expect(core.claims).toEqual([{ redemptionId: coupon.redemptionId, code: 'VERANO10' }]);
    expect(coupon).toMatchObject({ code: 'VERANO10', name: 'Verano 10%', offline: false, unlockedRuleIds: [] });

    const result = saveThreeBrushes(13_500, coupon.redemptionId);
    expect(result.status).toBe('saved');
    if (result.status !== 'saved') {
      return;
    }
    expect(rowsOf('SELECT rule_id, rule_name, discount_cents FROM sale_line_promotion')).toEqual([
      { rule_id: COUPON_ID, rule_name: 'Cupón VERANO10', discount_cents: 1_500 },
    ]);
    sales.markCompleted(result.sale.id, [{ method: 'cash', amountCents: 13_500, reference: null }]);

    const [queued] = rowsOf("SELECT payload FROM sync_outbox WHERE type = 'sale.completed'") as { payload: string }[];
    expect(JSON.parse(queued!.payload)).toMatchObject({
      totalCents: 13_500,
      coupon: { redemptionId: coupon.redemptionId, couponId: COUPON_ID, code: 'VERANO10', couponRevision: 1, offline: false },
    });
  });

  it('sends no coupon in a sale without one, as an older register would', () => {
    const result = saveThreeBrushes(15_000);
    expect(result.status).toBe('saved');
    if (result.status !== 'saved') {
      return;
    }
    sales.markCompleted(result.sale.id, [{ method: 'cash', amountCents: 15_000, reference: null }]);

    const [queued] = rowsOf("SELECT payload FROM sync_outbox WHERE type = 'sale.completed'") as { payload: string }[];
    expect(JSON.parse(queued!.payload)).not.toHaveProperty('coupon');
  });

  it('refuses a sale with a use the register does not hold, and saves nothing', () => {
    expect(saveThreeBrushes(13_500, uuidV7())).toEqual({ status: 'coupon_unavailable' });
    expect(rowsOf('SELECT * FROM sale')).toEqual([]);
  });

  it('never lets two completed sales carry the same use', async () => {
    core.answer = claimed(TEN_PERCENT);
    const coupon = heldOf(await desk.claim({ code: 'VERANO10' }));
    const first = saveThreeBrushes(13_500, coupon.redemptionId);
    if (first.status !== 'saved') {
      throw new Error('The first sale was not saved');
    }
    sales.markCompleted(first.sale.id, [{ method: 'cash', amountCents: 13_500, reference: null }]);

    expect(saveThreeBrushes(13_500, coupon.redemptionId)).toEqual({ status: 'coupon_unavailable' });
  });

  it('keeps the use when a pending sale is cancelled, so the next try still has it', async () => {
    core.answer = claimed(TEN_PERCENT);
    const coupon = heldOf(await desk.claim({ code: 'VERANO10' }));
    const first = saveThreeBrushes(13_500, coupon.redemptionId);
    if (first.status !== 'saved') {
      throw new Error('The first sale was not saved');
    }
    pendingSales.cancel(first.sale.id);

    expect(saveThreeBrushes(13_500, coupon.redemptionId).status).toBe('saved');
  });

  it('applies a rule marked couponOnly only to the sale whose coupon unlocks it', async () => {
    const ruleId = uuidV7();
    rules = [
      {
        id: ruleId,
        revision: 1,
        definition: {
          schemaVersion: 3,
          name: '3x2 con cupón',
          active: true,
          priority: 10,
          stackable: false,
          validFrom: null,
          validUntil: null,
          target: { kind: 'products', productIds: [brush] },
          condition: { minQuantityMilli: 0 },
          action: { type: 'buy_x_pay_y', buyQuantity: 3, payQuantity: 2 },
          couponOnly: true,
        },
      },
    ];
    expect(saveThreeBrushes(15_000).status).toBe('saved');

    core.answer = claimed({ ...TEN_PERCENT, code: 'TRESDOS', benefit: { kind: 'rule', ruleId } }, { unlockedRuleIds: [ruleId] });
    const coupon = heldOf(await desk.claim({ code: 'TRESDOS' }));

    expect(coupon.rules).toEqual([]);
    expect(saveThreeBrushes(10_000, coupon.redemptionId).status).toBe('saved');
  });

  it('passes the refusal of the core to the cashier in words', async () => {
    core.answer = () => ({ status: 'refused', code: 'coupon_exhausted' });

    expect(await desk.claim({ code: 'VERANO10' })).toEqual({ status: 'refused', reason: 'coupon_exhausted', message: COUPON_REFUSAL_MESSAGES.coupon_exhausted });
  });

  it('refuses a code that cannot be one without asking the core', async () => {
    expect(await desk.claim({ code: 'a b' })).toMatchObject({ status: 'refused', reason: 'invalid_code' });
    expect(core.claims).toEqual([]);
  });

  it('accepts offline a coupon of many uses without limits that the core validated this week', async () => {
    await validateOnline(TEN_PERCENT, new Date(NOW.getTime() - OFFLINE_VALIDITY_MS + 60_000));

    const coupon = heldOf(await desk.claim({ code: 'VERANO10' }));
    expect(coupon.offline).toBe(true);
    const result = saveThreeBrushes(13_500, coupon.redemptionId);
    if (result.status !== 'saved') {
      throw new Error('The offline sale was not saved');
    }
    sales.markCompleted(result.sale.id, [{ method: 'cash', amountCents: 13_500, reference: null }]);

    const [queued] = rowsOf("SELECT payload FROM sync_outbox WHERE type = 'sale.completed'") as { payload: string }[];
    expect(JSON.parse(queued!.payload)).toMatchObject({ coupon: { couponId: COUPON_ID, offline: true } });
    await desk.release(coupon.redemptionId);
    expect(core.releases).toEqual([expect.any(String)]);
  });

  it('refuses offline a coupon of one use, with the message that says why', async () => {
    await validateOnline(ONE_USE);

    expect(await desk.claim({ code: 'REGALO' })).toEqual({
      status: 'refused',
      reason: 'offline_single_use',
      message: 'Sin internet no se puede usar un cupón de un solo uso. Cobra sin cupón o espera a que vuelva la conexión.',
    });
  });

  it('refuses offline a coupon it never validated, one validated more than a week ago, and one with a limit', async () => {
    expect(await desk.claim({ code: 'VERANO10' })).toMatchObject({ status: 'refused', reason: 'offline_unavailable' });

    await validateOnline(TEN_PERCENT, new Date(NOW.getTime() - OFFLINE_VALIDITY_MS - 60_000));
    expect(await desk.claim({ code: 'VERANO10' })).toMatchObject({ status: 'refused', reason: 'offline_unavailable' });

    await validateOnline({ ...TEN_PERCENT, maxRedemptions: 100 });
    expect(await desk.claim({ code: 'VERANO10' })).toMatchObject({ status: 'refused', reason: 'offline_unavailable' });
  });

  it('refuses offline a coupon whose rule this register does not keep', async () => {
    await validateOnline({ ...TEN_PERCENT, code: 'TRESDOS', benefit: { kind: 'rule', ruleId: uuidV7() } });

    expect(await desk.claim({ code: 'TRESDOS' })).toMatchObject({ status: 'refused', reason: 'offline_unavailable' });
  });

  it('gives an online use back to the core and forgets it', async () => {
    core.answer = claimed(TEN_PERCENT);
    const coupon = heldOf(await desk.claim({ code: 'VERANO10' }));

    await desk.release(coupon.redemptionId);

    expect(core.releases).toEqual([coupon.redemptionId]);
    expect(desk.use(coupon.redemptionId)).toBeNull();
  });

  it('treats an answer for another use as no answer', () => {
    expect(() => parseClaim({ redemptionId: uuidV7() }, uuidV7())).toThrow(CouponUnreachableError);
  });
});
