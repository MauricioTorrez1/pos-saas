'use client';

import { useRouter } from 'next/navigation';
import { useState, useTransition, type FormEvent } from 'react';
import type { CouponSaveOutcome } from '@/app/promotions/coupons/actions';
import { buildCouponDefinition, EMPTY_COUPON_FORM, type BenefitKind, type CouponErrors, type CouponFormValues } from '@/lib/promotions/coupon-form';

/** A promotion marked «Solo con cupón» that a coupon may unlock. */
export interface CouponOnlyRule {
  id: string;
  name: string;
}

interface CouponFormProps {
  /** The promotions marked «Solo con cupón». */
  rules: CouponOnlyRule[];
  /** Saves the definition; the page bound the UUIDv7 of the new coupon. */
  save: (definition: unknown) => Promise<CouponSaveOutcome>;
}

const BENEFITS: readonly { kind: BenefitKind; label: string; hint: string }[] = [
  { kind: 'percent_off', label: 'Porcentaje', hint: 'Sobre lo que cuesta la venta después de las demás promociones.' },
  { kind: 'amount_off', label: 'Monto fijo', hint: 'Pesos menos en la venta, repartidos entre sus renglones.' },
  { kind: 'rule', label: 'Desbloquear una promoción', hint: 'Una promoción marcada «Solo con cupón».' },
];

function FieldError({ id, message }: { id: string; message: string | undefined }) {
  return message ? (
    <p id={id} className="field__error" role="alert">
      {message}
    </p>
  ) : null;
}

/**
 * Creates a coupon (F3-15, ADR 0153): a code the customer says at the register and what it gives. The same parser the
 * register and the core use checks it before it is sent.
 */
export function CouponForm({ rules, save }: CouponFormProps) {
  const router = useRouter();
  const [values, setValues] = useState<CouponFormValues>(EMPTY_COUPON_FORM);
  const [errors, setErrors] = useState<CouponErrors>({});
  const [pending, startTransition] = useTransition();
  const set = <K extends keyof CouponFormValues>(key: K, value: CouponFormValues[K]) => setValues((current) => ({ ...current, [key]: value }));

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const built = buildCouponDefinition(values);
    if (!built.ok) {
      setErrors(built.errors);
      return;
    }
    setErrors({});
    startTransition(async () => {
      const outcome = await save(built.definition);
      if (outcome.ok) {
        router.push('/promotions/coupons?saved=1');
        router.refresh();
      } else {
        setErrors(outcome.errors);
      }
    });
  }

  return (
    <form className="form" onSubmit={submit} noValidate aria-label="Nuevo cupón">
      {errors.form && (
        <p className="notice notice--danger" role="alert">
          {errors.form}
        </p>
      )}
      <div className="form__row">
        <div className="field">
          <label htmlFor="coupon-code">Código</label>
          <input
            id="coupon-code"
            value={values.code}
            maxLength={24}
            autoComplete="off"
            onChange={(event) => set('code', event.target.value.toUpperCase())}
            aria-invalid={Boolean(errors.code)}
            aria-describedby="coupon-code-error"
          />
          <p className="field__hint">Lo que el cliente dice en la caja, como VERANO10. No cambia después.</p>
          <FieldError id="coupon-code-error" message={errors.code} />
        </div>
        <div className="field">
          <label htmlFor="coupon-name">Nombre</label>
          <input id="coupon-name" value={values.name} maxLength={120} onChange={(event) => set('name', event.target.value)} aria-invalid={Boolean(errors.name)} />
          <p className="field__hint">Lo ve el cajero al aplicarlo.</p>
          <FieldError id="coupon-name-error" message={errors.name} />
        </div>
      </div>

      <fieldset className="fieldset">
        <legend>¿Qué da?</legend>
        {BENEFITS.map((choice) => (
          <label key={choice.kind} className="choice">
            <input type="radio" name="benefitKind" value={choice.kind} checked={values.benefitKind === choice.kind} onChange={() => set('benefitKind', choice.kind)} />
            <span>
              <strong>{choice.label}</strong> <span className="field__hint">{choice.hint}</span>
            </span>
          </label>
        ))}
        {values.benefitKind === 'rule' ? (
          <div className="field">
            <label htmlFor="coupon-rule">Promoción que desbloquea</label>
            <select id="coupon-rule" value={values.ruleId} onChange={(event) => set('ruleId', event.target.value)}>
              <option value="">Elige una promoción</option>
              {rules.map((rule) => (
                <option key={rule.id} value={rule.id}>
                  {rule.name}
                </option>
              ))}
            </select>
            {rules.length === 0 && <p className="field__hint">Aún no tienes promociones marcadas «Solo con cupón». Crea una en Nueva promoción.</p>}
          </div>
        ) : (
          <div className="form__row">
            {values.benefitKind === 'percent_off' ? (
              <div className="field field--narrow">
                <label htmlFor="coupon-percent">Descuento (%)</label>
                <input id="coupon-percent" inputMode="decimal" value={values.percent} onChange={(event) => set('percent', event.target.value)} />
              </div>
            ) : (
              <div className="field field--narrow">
                <label htmlFor="coupon-amount">Descuento ($)</label>
                <input id="coupon-amount" inputMode="decimal" value={values.amount} onChange={(event) => set('amount', event.target.value)} />
              </div>
            )}
            <div className="field field--narrow">
              <label htmlFor="coupon-min">Compra mínima ($)</label>
              <input id="coupon-min" inputMode="decimal" value={values.minOrder} placeholder="Sin mínimo" onChange={(event) => set('minOrder', event.target.value)} />
            </div>
          </div>
        )}
        <FieldError id="coupon-benefit-error" message={errors.benefit} />
      </fieldset>

      <fieldset className="fieldset">
        <legend>¿Cuántas veces?</legend>
        <label className="choice">
          <input type="radio" name="usage" value="single_use" checked={values.usage === 'single_use'} onChange={() => set('usage', 'single_use')} />
          <span>
            <strong>Un solo uso</strong> <span className="field__hint">Una sola venta. La caja necesita internet para aceptarlo.</span>
          </span>
        </label>
        <label className="choice">
          <input type="radio" name="usage" value="multi_use" checked={values.usage === 'multi_use'} onChange={() => set('usage', 'multi_use')} />
          <span>
            <strong>Varios usos</strong>{' '}
            <span className="field__hint">Sin límites, la caja también lo acepta sin internet si lo validó en los últimos 7 días.</span>
          </span>
        </label>
        {values.usage === 'multi_use' && (
          <div className="form__row">
            <div className="field field--narrow">
              <label htmlFor="coupon-max">Usos en total</label>
              <input id="coupon-max" inputMode="numeric" value={values.maxRedemptions} placeholder="Sin límite" onChange={(event) => set('maxRedemptions', event.target.value)} />
            </div>
            <div className="field field--narrow">
              <label htmlFor="coupon-per-buyer">Usos por cliente</label>
              <input id="coupon-per-buyer" inputMode="numeric" value={values.maxPerBuyer} placeholder="Sin límite" onChange={(event) => set('maxPerBuyer', event.target.value)} />
            </div>
          </div>
        )}
        <FieldError id="coupon-limits-error" message={errors.limits ?? errors.usage} />
      </fieldset>

      <fieldset className="fieldset">
        <legend>¿Cuándo?</legend>
        <div className="form__row">
          <div className="field field--narrow">
            <label htmlFor="coupon-from">Primer día</label>
            <input id="coupon-from" type="date" value={values.validFrom} onChange={(event) => set('validFrom', event.target.value)} />
          </div>
          <div className="field field--narrow">
            <label htmlFor="coupon-until">Último día</label>
            <input id="coupon-until" type="date" value={values.validUntil} min={values.validFrom || undefined} onChange={(event) => set('validUntil', event.target.value)} />
          </div>
        </div>
        <FieldError id="coupon-validity-error" message={errors.validity} />
        <label className="check">
          <input type="checkbox" checked={values.active} onChange={(event) => set('active', event.target.checked)} /> Activo (desmárcalo para guardarlo en pausa)
        </label>
      </fieldset>

      <button type="submit" className="button" disabled={pending}>
        {pending ? 'Guardando…' : 'Crear cupón'}
      </button>
    </form>
  );
}
