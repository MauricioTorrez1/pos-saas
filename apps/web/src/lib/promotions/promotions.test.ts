import { describe, expect, it } from 'vitest';
import type { PanelConfig } from '../config';
import { formatBp, formatPesosE4, percentToBp, pesosToE4 } from './action-kinds';
import { failureErrors, messageForCode } from './messages';
import { previewRule } from './preview';
import { createPromotionsApi } from './promotions-api';
import { buildDefinition, EMPTY_RULE_FORM, valuesFromDefinition, type PickedProduct, type RuleFormValues } from './rule-form';
import { businessToday, describeAction, describeValidity, parseStatusFilter, sortRows, statusOf, toRow } from './rule-status';

const HAMMER: PickedProduct = { id: '0192f3a4-7b1c-7e2d-8a3f-5c9d1e2b4a01', name: 'Martillo', unitPrice: '150.0000', unit: 'piece' };
const CABLE: PickedProduct = { id: '0192f3a4-7b1c-7e2d-8a3f-5c9d1e2b4a02', name: 'Cable', unitPrice: '12.3450', unit: 'meter' };

function form(patch: Partial<RuleFormValues>): RuleFormValues {
  return { ...EMPTY_RULE_FORM, name: 'Martillos al 15%', products: [HAMMER], actionValues: { percent: '15' }, ...patch };
}

function definitionOf(patch: Partial<RuleFormValues>) {
  const built = buildDefinition(form(patch));
  if (!built.ok) {
    throw new Error(JSON.stringify(built.errors));
  }
  return built.definition;
}

describe('money inputs', () => {
  it('reads pesos and percentages by moving the point, never through a float', () => {
    expect(pesosToE4('12.345')).toBe(123_450);
    expect(pesosToE4('$1,234.5')).toBe(12_345_000);
    expect(pesosToE4('0.1')).toBe(1000);
    expect(pesosToE4('1.23456')).toBeNull();
    expect(pesosToE4('-5')).toBeNull();
    expect(percentToBp('12.5')).toBe(1250);
    expect(percentToBp('15 %')).toBe(1500);
    expect(percentToBp('0.29')).toBe(29);
    expect(percentToBp('1.234')).toBeNull();
  });

  it('writes them back for people', () => {
    expect(formatBp(1250)).toBe('12.5');
    expect(formatBp(1500)).toBe('15');
    expect(formatBp(5)).toBe('0.05');
    expect(formatPesosE4(125_000)).toBe('$12.50');
    expect(formatPesosE4(123_450)).toBe('$12.345');
  });
});

describe('buildDefinition', () => {
  it('builds a version 1 definition the shared parser accepts', () => {
    expect(definitionOf({ minQuantity: '2.5', validFrom: '2027-06-01', validUntil: '2027-06-30', priority: '10' })).toEqual({
      schemaVersion: 1,
      name: 'Martillos al 15%',
      active: true,
      priority: 10,
      stackable: false,
      validFrom: '2027-06-01',
      validUntil: '2027-06-30',
      target: { kind: 'products', productIds: [HAMMER.id] },
      condition: { minQuantityMilli: 2500 },
      action: { type: 'percent_off', percentBp: 1500 },
    });
  });

  it('saves a promotion «Solo con cupón» as version 3, so a register that predates coupons skips it (F3-15)', () => {
    const definition = definitionOf({ couponOnly: true });

    expect(definition).toMatchObject({ schemaVersion: 3, couponOnly: true, action: { type: 'percent_off', percentBp: 1500 } });
    expect(valuesFromDefinition(definition, [HAMMER]).couponOnly).toBe(true);
    expect(toRow({ id: 'a', revision: 1, definition, updatedAt: '' }, '2027-05-15')).toMatchObject({ couponOnly: true, editable: true });
    expect(definitionOf({})).not.toHaveProperty('couponOnly');
  });

  it('builds the other actions and targets', () => {
    expect(definitionOf({ actionType: 'amount_off', actionValues: { amount: '5' } }).action).toEqual({ type: 'amount_off', amountPerUnitE4: 50_000 });
    expect(definitionOf({ actionType: 'price_override', actionValues: { price: '0' } }).action).toEqual({ type: 'price_override', unitPriceE4: 0 });
    expect(definitionOf({ targetKind: 'brands', codes: 'Truper,\n Pretul ' }).target).toEqual({ kind: 'brands', brands: ['Truper', 'Pretul'] });
    expect(definitionOf({ targetKind: 'categories', codes: 'PINT' }).target).toEqual({ kind: 'categories', categoryCodes: ['PINT'] });
  });

  it('shows every mistake next to its field, in Spanish', () => {
    const built = buildDefinition(
      form({ name: ' ', priority: '1001', validFrom: '2027-06-30', validUntil: '2027-06-01', products: [], minQuantity: '1.2345', actionValues: { percent: '0' } }),
    );
    expect(built.ok).toBe(false);
    expect(!built.ok && Object.keys(built.errors).sort()).toEqual(['action', 'minQuantity', 'name', 'priority', 'target', 'validity']);
    expect(!built.ok && built.errors.action).toMatch(/porcentaje del 0.01 al 100/);
    expect(buildDefinition(form({ targetKind: 'brands', codes: 'Truper\nTruper' })).ok).toBe(false);
    expect(buildDefinition(form({ actionType: 'buy_x_get_y' })).ok).toBe(false);
  });

  it('fills the form back from a saved rule', () => {
    const definition = definitionOf({ minQuantity: '2.5', actionType: 'amount_off', actionValues: { amount: '12.345' } });
    const values = valuesFromDefinition(definition, [HAMMER]);
    expect(values.minQuantity).toBe('2.5');
    expect(values.actionValues).toEqual({ amount: '12.345' });
    expect(buildDefinition(values)).toEqual({ ok: true, definition });
  });
});

describe('status and list', () => {
  const today = '2027-06-15';

  it('tells active, scheduled, paused and expired apart; expired wins over paused', () => {
    expect(statusOf({ active: true, validFrom: null, validUntil: null }, today)).toBe('active');
    expect(statusOf({ active: true, validFrom: '2027-06-15', validUntil: '2027-06-15' }, today)).toBe('active');
    expect(statusOf({ active: true, validFrom: '2027-06-16', validUntil: null }, today)).toBe('scheduled');
    expect(statusOf({ active: false, validFrom: '2027-06-16', validUntil: null }, today)).toBe('paused');
    expect(statusOf({ active: false, validFrom: null, validUntil: '2027-06-14' }, today)).toBe('expired');
  });

  it('takes the business day of Mexico City, not the one of UTC', () => {
    expect(businessToday(new Date('2027-06-01T05:30:00Z'))).toBe('2027-05-31');
  });

  it('describes a rule and keeps one of a later version, read-only', () => {
    const row = toRow({ id: 'a', revision: 3, definition: definitionOf({ validUntil: '2027-06-30' }), updatedAt: '' }, today);
    expect(row).toMatchObject({ name: 'Martillos al 15%', status: 'active', action: '15% de descuento', target: '1 producto', validity: 'Hasta el 30 jun 2027' });
    const later = toRow({ id: 'b', revision: 1, definition: { schemaVersion: 2, name: '3x2 en brochas', active: true, validFrom: null, validUntil: null }, updatedAt: '' }, today);
    expect(later).toMatchObject({ name: '3x2 en brochas', definition: null, status: 'active' });
    expect(describeValidity('2027-06-01', '2027-06-01')).toBe('Solo el 1 jun 2027');
    const stacking = toRow(
      { id: 'c', revision: 1, definition: { ...definitionOf({}), schemaVersion: 2, stackable: true, target: { kind: 'all' } }, updatedAt: '' },
      today,
    );
    expect(stacking).toMatchObject({ editable: false, target: 'Toda la venta', action: '15% de descuento' });
    expect(row.editable).toBe(true);
    expect(describeAction({ type: 'buy_x_pay_y', buyQuantity: 3000, payQuantity: 2000 })).toBe('Lleva 3, paga 2');
    expect(describeAction({ type: 'order_amount_off', amountCents: 5000, minOrderCents: 50_000 })).toBe('$50.00 menos sobre la venta desde $500.00');
  });

  it('orders by status, then priority, then name, and reads the filter', () => {
    const rows = [
      toRow({ id: '1', revision: 1, definition: definitionOf({ name: 'B', validUntil: '2027-01-01' }), updatedAt: '' }, today),
      toRow({ id: '2', revision: 1, definition: definitionOf({ name: 'C', priority: '5' }), updatedAt: '' }, today),
      toRow({ id: '3', revision: 1, definition: definitionOf({ name: 'A', priority: '5' }), updatedAt: '' }, today),
      toRow({ id: '4', revision: 1, definition: definitionOf({ name: 'D', priority: '9' }), updatedAt: '' }, today),
    ];
    expect(sortRows(rows).map((row) => row.name)).toEqual(['D', 'A', 'C', 'B']);
    expect(parseStatusFilter('paused')).toBe('paused');
    expect(parseStatusFilter('nope')).toBeNull();
  });
});

describe('previewRule', () => {
  const today = '2027-06-15';

  it('prices the sample with the shared evaluator, rounding once per line', () => {
    const preview = previewRule({ definition: definitionOf({ actionValues: { percent: '15' } }), sample: HAMMER, today, others: [] });
    expect(preview).toEqual({ kind: 'ok', quantityMilli: 1000, baseCents: 15_000, discountCents: 2250, amountCents: 12_750, day: today, beatenBy: null });
  });

  it('sells the minimum quantity and previews a scheduled rule on its first day', () => {
    const preview = previewRule({
      definition: definitionOf({ products: [CABLE], minQuantity: '2.5', validFrom: '2027-07-01', actionType: 'amount_off', actionValues: { amount: '1' } }),
      sample: CABLE,
      today,
      others: [],
    });
    // 12.345 × 2.5 = 30.8625 → 30.86; one peso off per meter is 2.50 off.
    expect(preview).toMatchObject({ kind: 'ok', quantityMilli: 2500, baseCents: 3086, discountCents: 250, day: '2027-07-01' });
  });

  it('says when another rule wins, when a special price is higher, and when pieces would be split', () => {
    const stronger = { id: 'other', name: 'Liquidación', definition: definitionOf({ name: 'Liquidación', priority: '50' }) };
    expect(previewRule({ definition: definitionOf({}), sample: HAMMER, today, others: [stronger] })).toMatchObject({ beatenBy: 'Liquidación' });
    expect(previewRule({ definition: definitionOf({ actionType: 'price_override', actionValues: { price: '200' } }), sample: HAMMER, today, others: [] })).toMatchObject({
      discountCents: 0,
    });
    expect(previewRule({ definition: definitionOf({ minQuantity: '1.5' }), sample: HAMMER, today, others: [] })).toMatchObject({ kind: 'problem' });
    expect(previewRule({ definition: definitionOf({ validUntil: '2027-06-01' }), sample: HAMMER, today, others: [] })).toMatchObject({ kind: 'problem' });
  });
});

describe('messages', () => {
  it('maps the shared codes and the answers of the endpoint', () => {
    expect(messageForCode('invalid_priority').field).toBe('priority');
    expect(messageForCode('something_new').field).toBe('form');
    const failure = (status: number, code?: string) => ({ ok: false as const, status, detail: null, problem: code ? { code } : {} });
    expect(failureErrors(failure(422, 'invalid_validity'), 'create')).toEqual({ validity: messageForCode('invalid_validity').message });
    expect(failureErrors(failure(409, 'rule_conflict'), 'update').form).toMatch(/Alguien cambió/);
    expect(failureErrors(failure(409, 'rule_conflict'), 'create').form).toMatch(/identificador/);
    expect(failureErrors(failure(403), 'create').form).toMatch(/Solo el dueño/);
    expect(failureErrors(failure(0), 'remove').form).toMatch(/no responde/);
  });
});

describe('createPromotionsApi', () => {
  it('calls the endpoints of the core with the token', async () => {
    const calls: { url: string; method: string; body: unknown; auth: string | null }[] = [];
    const fetcher = (async (url: URL, init: RequestInit) => {
      const headers = new Headers(init.headers);
      calls.push({ url: url.toString(), method: init.method ?? 'GET', body: init.body ? JSON.parse(String(init.body)) : null, auth: headers.get('Authorization') });
      return init.method === 'DELETE' ? new Response(null, { status: 204 }) : Response.json([]);
    }) as typeof fetch;
    const api = createPromotionsApi({ coreApiUrl: new URL('http://core.test') } as PanelConfig, 'token', fetcher);
    await api.list();
    await api.create('id-1', { name: 'x' });
    await api.update('id-1', 4, { name: 'y' });
    await api.remove('id-1');
    expect(calls.map(({ method, url }) => `${method} ${url}`)).toEqual([
      'GET http://core.test/promotions/rules',
      'POST http://core.test/promotions/rules',
      'PUT http://core.test/promotions/rules/id-1',
      'DELETE http://core.test/promotions/rules/id-1',
    ]);
    expect(calls[1]?.body).toEqual({ id: 'id-1', definition: { name: 'x' } });
    expect(calls[2]?.body).toEqual({ revision: 4, definition: { name: 'y' } });
    expect(calls.every((call) => call.auth === 'Bearer token')).toBe(true);
  });
});
