import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { PromotionRuleRecord } from '../../shared/promotions';
import { CashSessionStore } from '../cash/cash-session-store';
import { LocalStore } from '../local-store/local-store';
import { ProductCatalog } from '../local-store/product-catalog';
import { SaleStore } from '../local-store/sale-store';
import { uuidV7 } from '../uuid-v7';
import { PendingSales, type SalePromotionSource } from './pending-sales';

const TENANT = 'tenant-a';
/** A brush of $50.00 with VAT included. */
const BRUSH_PRICE_E4 = 500_000;

let directory: string;
let store: LocalStore;
let sales: SaleStore;
let rules: PromotionRuleRecord[];
let failed: ReturnType<typeof vi.fn<(error: unknown) => void>>;
let pendingSales: PendingSales;
let cashSessionId: string;

function newPendingSales(source: SalePromotionSource): PendingSales {
  return new PendingSales(new ProductCatalog(store, TENANT), sales, () => ({ cashierId: uuidV7(), cashSessionId }), null, null, null, source);
}

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'pending-promotions-'));
  store = LocalStore.open({ path: join(directory, 'pos.db'), appVersion: '1.0.0' });
  sales = new SaleStore(store, TENANT);
  cashSessionId = new CashSessionStore(store, TENANT).open(uuidV7(), 0);
  rules = [];
  failed = vi.fn<(error: unknown) => void>();
  pendingSales = newPendingSales({ rules: () => rules, failed });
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

function threeForTwo(productId: string): PromotionRuleRecord {
  return {
    id: uuidV7(),
    revision: 2,
    definition: {
      schemaVersion: 2,
      name: '3x2 en brochas',
      active: true,
      priority: 10,
      stackable: false,
      validFrom: null,
      validUntil: null,
      target: { kind: 'products', productIds: [productId] },
      condition: { minQuantityMilli: 0 },
      action: { type: 'buy_x_pay_y', buyQuantity: 3, payQuantity: 2 },
    },
  };
}

function rowsOf(sql: string): Record<string, unknown>[] {
  return store.prepare(sql).all() as Record<string, unknown>[];
}

describe('promotions at checkout (F3-14)', () => {
  it('charges a 3x2, keeps the discount on the line with its rule and revision, and sends it to the core', () => {
    const brush = addProduct('Brocha de 4"', BRUSH_PRICE_E4);
    const rule = threeForTwo(brush);
    rules = [rule];

    const result = pendingSales.save({ idempotencyKey: crypto.randomUUID(), lines: [{ productId: brush, quantityMilli: 3000 }], expectedTotalCents: 10_000 });

    expect(result.status).toBe('saved');
    if (result.status !== 'saved') {
      return;
    }
    expect(result.sale.totalCents).toBe(10_000);
    expect(rowsOf('SELECT promotion_base_cents, line_total_cents FROM sale_line')).toEqual([{ promotion_base_cents: 15_000, line_total_cents: 10_000 }]);
    expect(rowsOf('SELECT position, rule_id, rule_revision, rule_name, discount_cents FROM sale_line_promotion')).toEqual([
      { position: 1, rule_id: rule.id, rule_revision: 2, rule_name: '3x2 en brochas', discount_cents: 5_000 },
    ]);

    sales.markCompleted(result.sale.id, [{ method: 'cash', amountCents: 10_000, reference: null }]);

    const [queued] = rowsOf("SELECT payload FROM sync_outbox WHERE type = 'sale.completed'") as { payload: string }[];
    const payload = JSON.parse(queued!.payload) as { lines: { promotion?: unknown; lineTotalCents: number }[] };
    expect(payload.lines[0]).toMatchObject({
      lineTotalCents: 10_000,
      promotion: { baseAmountCents: 15_000, discounts: [{ ruleId: rule.id, ruleRevision: 2, ruleName: '3x2 en brochas', discountCents: 5_000 }] },
    });
  });

  it('tells the core that promotions looked at a line and gave it nothing', () => {
    const brush = addProduct('Brocha de 4"', BRUSH_PRICE_E4);
    rules = [threeForTwo(brush)];

    const result = pendingSales.save({ idempotencyKey: crypto.randomUUID(), lines: [{ productId: brush, quantityMilli: 2000 }], expectedTotalCents: 10_000 });

    expect(result.status).toBe('saved');
    expect(rowsOf('SELECT promotion_base_cents FROM sale_line')).toEqual([{ promotion_base_cents: 10_000 }]);
    expect(rowsOf('SELECT * FROM sale_line_promotion')).toEqual([]);
  });

  it('never touches a price typed by hand for this sale', () => {
    const brush = addProduct('Brocha de 4"', BRUSH_PRICE_E4);
    rules = [threeForTwo(brush)];

    const result = pendingSales.save({
      idempotencyKey: crypto.randomUUID(),
      lines: [{ productId: brush, quantityMilli: 3000, saleUnitPriceE4: 450_000 }],
      expectedTotalCents: 13_500,
    });

    expect(result.status).toBe('saved');
    expect(rowsOf('SELECT promotion_base_cents, line_total_cents FROM sale_line')).toEqual([{ promotion_base_cents: null, line_total_cents: 13_500 }]);
  });

  it('refuses a sale whose screen did not show the promotion, so the customer pays what he saw', () => {
    const brush = addProduct('Brocha de 4"', BRUSH_PRICE_E4);
    rules = [threeForTwo(brush)];

    const result = pendingSales.save({ idempotencyKey: crypto.randomUUID(), lines: [{ productId: brush, quantityMilli: 3000 }], expectedTotalCents: 15_000 });

    expect(result.status).not.toBe('saved');
  });

  it('sells at the regular price and writes it down when the rules cannot be read (fail open)', () => {
    const brush = addProduct('Brocha de 4"', BRUSH_PRICE_E4);
    pendingSales = newPendingSales({
      rules: () => {
        throw new Error('the local store is busy');
      },
      failed,
    });

    const result = pendingSales.save({ idempotencyKey: crypto.randomUUID(), lines: [{ productId: brush, quantityMilli: 3000 }], expectedTotalCents: 15_000 });

    expect(result.status).toBe('saved');
    expect(failed).toHaveBeenCalled();
  });

  it('lists the rules for the screen, and none when they cannot be read', () => {
    const brush = addProduct('Brocha de 4"', BRUSH_PRICE_E4);
    rules = [threeForTwo(brush)];
    expect(pendingSales.promotionRules()).toEqual(rules);

    const broken = newPendingSales({
      rules: () => {
        throw new Error('unreadable');
      },
      failed,
    });
    expect(broken.promotionRules()).toEqual([]);
    expect(failed).toHaveBeenCalledTimes(1);
  });
});
