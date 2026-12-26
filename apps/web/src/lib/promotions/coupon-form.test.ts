import { describe, expect, it } from 'vitest';
import { buildCouponDefinition, couponFailureErrors, EMPTY_COUPON_FORM, toCouponRow, type CouponFormValues } from './coupon-form';

const RULE = '0194f000-0000-7000-8000-0000000000f1';

function form(changes: Partial<CouponFormValues>): CouponFormValues {
  return { ...EMPTY_COUPON_FORM, code: 'verano10', name: 'Verano 10%', percent: '10', ...changes };
}

describe('the coupon form (F3-15)', () => {
  it('builds a coupon of one use with its code in capitals and no limits', () => {
    expect(buildCouponDefinition(form({ maxRedemptions: '5' }))).toEqual({
      ok: true,
      definition: {
        schemaVersion: 1,
        code: 'VERANO10',
        name: 'Verano 10%',
        active: true,
        usage: 'single_use',
        validFrom: null,
        validUntil: null,
        maxRedemptions: null,
        maxPerBuyer: null,
        benefit: { kind: 'percent_off', percentBp: 1000, minOrderCents: 0 },
      },
    });
  });

  it('builds a coupon of many uses with limits, an amount and a minimum in cents', () => {
    const built = buildCouponDefinition(form({ usage: 'multi_use', maxRedemptions: '100', maxPerBuyer: '1', benefitKind: 'amount_off', amount: '50', minOrder: '300.50' }));

    expect(built).toMatchObject({ ok: true, definition: { maxRedemptions: 100, maxPerBuyer: 1, benefit: { kind: 'amount_off', amountCents: 5_000, minOrderCents: 30_050 } } });
  });

  it('builds a coupon that unlocks a promotion, and asks for one when none was chosen', () => {
    expect(buildCouponDefinition(form({ benefitKind: 'rule', ruleId: RULE }))).toMatchObject({ ok: true, definition: { benefit: { kind: 'rule', ruleId: RULE } } });
    expect(buildCouponDefinition(form({ benefitKind: 'rule' }))).toEqual({ ok: false, errors: { benefit: 'Elige la promoción «Solo con cupón» que desbloquea.' } });
  });

  it('shows every mistake next to its field', () => {
    expect(buildCouponDefinition(form({ code: 'a' }))).toMatchObject({ ok: false, errors: { code: expect.stringContaining('de 3 a 24') } });
    expect(buildCouponDefinition(form({ percent: '101' }))).toMatchObject({ ok: false, errors: { benefit: expect.stringContaining('100%') } });
    expect(buildCouponDefinition(form({ usage: 'multi_use', maxPerBuyer: '0' }))).toMatchObject({ ok: false, errors: { limits: expect.any(String) } });
    expect(buildCouponDefinition(form({ validFrom: '2027-02-01', validUntil: '2027-01-01' }))).toMatchObject({ ok: false, errors: { validity: expect.any(String) } });
  });

  it('turns the answers of the core into sentences for the owner', () => {
    expect(couponFailureErrors({ ok: false, status: 409, detail: null, problem: { code: 'coupon_code_taken' } })).toEqual({
      code: 'Ya tienes otro cupón con ese código. Elige uno distinto.',
    });
    expect(couponFailureErrors({ ok: false, status: 0, detail: null, problem: {} }).form).toContain('no responde');
  });

  it('describes a coupon for the list, with the name of the promotion it unlocks', () => {
    const built = buildCouponDefinition(form({ code: 'MARTILLO', benefitKind: 'rule', ruleId: RULE }));
    if (!built.ok) {
      throw new Error('The coupon was not built');
    }
    const row = toCouponRow({ id: 'c', revision: 2, definition: built.definition, updatedAt: '', redeemed: 3, held: 1 }, '2027-05-15', new Map([[RULE, '3x2 en martillos']]));

    expect(row).toMatchObject({ code: 'MARTILLO', benefit: 'Desbloquea «3x2 en martillos»', usage: 'Un solo uso · requiere internet', status: 'active', redeemed: 3, held: 1 });
  });

  it('still lists a coupon of a later version, which it cannot read', () => {
    expect(toCouponRow({ id: 'c', revision: 1, definition: { schemaVersion: 2, code: 'NUEVO', name: 'Nuevo', active: true }, updatedAt: '', redeemed: 0, held: 0 }, '2027-05-15', new Map())).toMatchObject({
      code: 'NUEVO',
      definition: null,
      benefit: 'Un tipo que este panel aún no edita',
    });
  });
});
