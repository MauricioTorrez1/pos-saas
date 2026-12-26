'use client';

import { formatCents } from '@pos-saas/money';
import { useRouter } from 'next/navigation';
import { useMemo, useState, useTransition, type FormEvent } from 'react';
import type { SaveOutcome } from '@/app/promotions/actions';
import { formatPrice, formatQuantity } from '@/lib/catalog/decimal-text';
import { UNIT_LABELS } from '@/lib/catalog/types';
import { ACTION_KINDS, actionKindOf } from '@/lib/promotions/action-kinds';
import type { RuleErrors } from '@/lib/promotions/messages';
import { previewRule } from '@/lib/promotions/preview';
import { buildDefinition, type PickedProduct, type RuleFormValues, type TargetKind } from '@/lib/promotions/rule-form';
import { formatDay } from '@/lib/promotions/rule-status';
import { ProductPicker } from './product-picker';

/** The other rules of the business, for the preview. */
export interface OtherRule {
  id: string;
  name: string;
  definition: unknown;
}

interface RuleFormProps {
  initial: RuleFormValues;
  /** Today's business day, from the server. */
  today: string;
  others: readonly OtherRule[];
  /** Saves the definition: creates with the id the page rendered, or updates over the revision it loaded. */
  save: (definition: unknown) => Promise<SaveOutcome>;
  search: (query: string) => Promise<{ products: PickedProduct[]; error: string | null }>;
  submitLabel: string;
  /** Where to go after saving. */
  doneHref: string;
}

const TARGET_CHOICES: readonly { kind: TargetKind; label: string; hint: string }[] = [
  { kind: 'products', label: 'Productos', hint: 'Elige uno o varios productos del catálogo.' },
  { kind: 'categories', label: 'Categorías', hint: 'Aplica a cada producto de esas categorías.' },
  { kind: 'brands', label: 'Marcas', hint: 'Aplica a cada producto de esas marcas.' },
];

function quantityText(milli: number): string {
  return formatQuantity(`${Math.trunc(milli / 1000)}.${String(milli % 1000).padStart(3, '0')}`);
}

function FieldError({ id, message }: { id: string; message: string | undefined }) {
  return message ? (
    <p id={id} className="field__error" role="alert">
      {message}
    </p>
  ) : null;
}

/**
 * Creates or edits a promotion without JSON: the owner picks what it does, to what and when, and sees the price of a
 * sample product change as they type, computed by the same evaluator the register uses (ADR 0145).
 */
export function RuleForm({ initial, today, others, save, search, submitLabel, doneHref }: RuleFormProps) {
  const router = useRouter();
  const [values, setValues] = useState<RuleFormValues>(initial);
  const [errors, setErrors] = useState<RuleErrors>({});
  const [sample, setSample] = useState<PickedProduct | null>(initial.products[0] ?? null);
  const [pending, startTransition] = useTransition();

  const set = <K extends keyof RuleFormValues>(key: K, value: RuleFormValues[K]) => setValues((current) => ({ ...current, [key]: value }));
  const kind = actionKindOf(values.actionType);
  const built = useMemo(() => buildDefinition(values), [values]);
  const sampleInTarget = values.targetKind !== 'products' || (sample !== null && values.products.some((product) => product.id === sample.id));
  const preview = built.ok && sample && sampleInTarget ? previewRule({ definition: built.definition, sample, today, others }) : null;

  function pickProduct(product: PickedProduct) {
    setValues((current) => ({ ...current, products: [...current.products, product] }));
    // The first product picked becomes the sample, unless the sample is already one of the rule's products.
    if (!sampleInTarget || !sample) {
      setSample(product);
    }
  }

  function removeProduct(id: string) {
    const products = values.products.filter((product) => product.id !== id);
    set('products', products);
    if (sample?.id === id) {
      setSample(products[0] ?? null);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!built.ok) {
      setErrors(built.errors);
      return;
    }
    setErrors({});
    startTransition(async () => {
      const outcome = await save(built.definition);
      if (outcome.ok) {
        router.push(doneHref);
      } else {
        setErrors(outcome.errors);
      }
    });
  }

  return (
    <form className="form" onSubmit={submit} noValidate>
      {errors.form && (
        <p className="notice notice--danger" role="alert">
          {errors.form}
        </p>
      )}

      <div className="field">
        <label htmlFor="rule-name">Nombre</label>
        <input id="rule-name" value={values.name} maxLength={120} onChange={(event) => set('name', event.target.value)} aria-invalid={Boolean(errors.name)} aria-describedby="rule-name-error" />
        <p className="field__hint">Solo lo ves tú; en el ticket aparece como descuento.</p>
        <FieldError id="rule-name-error" message={errors.name} />
      </div>

      <fieldset className="fieldset">
        <legend>¿Qué hace?</legend>
        {ACTION_KINDS.map((choice) => (
          <label key={choice.type} className="choice">
            <input type="radio" name="actionType" value={choice.type} checked={values.actionType === choice.type} onChange={() => set('actionType', choice.type)} />
            <span>
              <strong>{choice.label}</strong> <span className="field__hint">{choice.summary}</span>
            </span>
          </label>
        ))}
        {kind?.fields.map((field) => (
          <div key={field.key} className="field field--narrow">
            <label htmlFor={`action-${field.key}`}>
              {field.label} ({field.affix})
            </label>
            <input
              id={`action-${field.key}`}
              inputMode="decimal"
              value={values.actionValues[field.key] ?? ''}
              onChange={(event) => set('actionValues', { ...values.actionValues, [field.key]: event.target.value })}
              aria-invalid={Boolean(errors.action)}
            />
            <p className="field__hint">{field.hint}</p>
          </div>
        ))}
        <FieldError id="rule-action-error" message={errors.action} />
      </fieldset>

      <fieldset className="fieldset">
        <legend>¿A qué aplica?</legend>
        {TARGET_CHOICES.map((choice) => (
          <label key={choice.kind} className="choice">
            <input type="radio" name="targetKind" value={choice.kind} checked={values.targetKind === choice.kind} onChange={() => set('targetKind', choice.kind)} />
            <span>
              <strong>{choice.label}</strong> <span className="field__hint">{choice.hint}</span>
            </span>
          </label>
        ))}
        {values.targetKind === 'products' ? (
          <>
            <ProductPicker id="target-search" label="Buscar productos" search={search} chosen={values.products} onPick={pickProduct} />
            {values.products.length > 0 && (
              <ul className="stack" aria-label="Productos de la promoción">
                {values.products.map((product) => (
                  <li key={product.id} className="form__row form__row--tight">
                    <span>
                      {product.name} · {formatPrice(product.unitPrice)}
                    </span>
                    <button type="button" className="button button--quiet" onClick={() => removeProduct(product.id)} aria-label={`Quitar ${product.name}`}>
                      Quitar
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </>
        ) : (
          <div className="field">
            <label htmlFor="target-codes">{values.targetKind === 'categories' ? 'Categorías' : 'Marcas'}</label>
            <textarea id="target-codes" rows={3} value={values.codes} onChange={(event) => set('codes', event.target.value)} aria-invalid={Boolean(errors.target)} />
            <p className="field__hint">
              Una por renglón, escrita igual que en el catálogo. Tu catálogo aún no guarda {values.targetKind === 'categories' ? 'categorías' : 'marcas'}: la promoción
              empezará a aplicar cuando las tenga.
            </p>
          </div>
        )}
        <FieldError id="rule-target-error" message={errors.target} />
        <div className="field field--narrow">
          <label htmlFor="rule-min">Cantidad mínima por producto</label>
          <input id="rule-min" inputMode="decimal" value={values.minQuantity} placeholder="Sin mínimo" onChange={(event) => set('minQuantity', event.target.value)} aria-invalid={Boolean(errors.minQuantity)} />
          <p className="field__hint">En piezas, metros, kilos o litros. Se suman todos los renglones del mismo producto en la venta.</p>
          <FieldError id="rule-min-error" message={errors.minQuantity} />
        </div>
      </fieldset>

      <fieldset className="fieldset">
        <legend>¿Cuándo?</legend>
        <div className="form__row">
          <div className="field field--narrow">
            <label htmlFor="rule-from">Primer día</label>
            <input id="rule-from" type="date" value={values.validFrom} onChange={(event) => set('validFrom', event.target.value)} />
          </div>
          <div className="field field--narrow">
            <label htmlFor="rule-until">Último día</label>
            <input id="rule-until" type="date" value={values.validUntil} min={values.validFrom || undefined} onChange={(event) => set('validUntil', event.target.value)} aria-invalid={Boolean(errors.validity)} />
          </div>
        </div>
        <p className="field__hint">Días completos en la hora de la Ciudad de México. Déjalos vacíos para empezar hoy o no ponerle fin.</p>
        <FieldError id="rule-validity-error" message={errors.validity} />
        <div className="field field--narrow">
          <label htmlFor="rule-priority">Prioridad</label>
          <input id="rule-priority" inputMode="numeric" value={values.priority} onChange={(event) => set('priority', event.target.value)} aria-invalid={Boolean(errors.priority)} />
          <p className="field__hint">Del 0 al 1000. Si dos promociones tocan el mismo producto, gana la de prioridad más alta; no se suman.</p>
          <FieldError id="rule-priority-error" message={errors.priority} />
        </div>
        <label className="check">
          <input type="checkbox" checked={values.active} onChange={(event) => set('active', event.target.checked)} /> Activa (desmárcala para guardarla en pausa)
        </label>
        <label className="check">
          <input type="checkbox" checked={values.couponOnly} onChange={(event) => set('couponOnly', event.target.checked)} /> Solo con cupón
        </label>
        <p className="field__hint">
          Marcada, la caja no la aplica sola: solo a la venta con un cupón que la desbloquee. Créalo en Cupones. Una caja que
          aún no conoce los cupones no la aplica.
        </p>
      </fieldset>

      <section className="panel stack" aria-labelledby="preview-title" aria-live="polite">
        <h2 id="preview-title" className="panel__label">
          Así se cobra
        </h2>
        {values.targetKind !== 'products' && (
          <ProductPicker id="sample-search" label="Producto de ejemplo" search={search} chosen={sample ? [sample] : []} onPick={setSample} />
        )}
        {values.targetKind === 'products' && values.products.length > 1 && (
          <div className="field field--narrow">
            <label htmlFor="sample-product">Producto de ejemplo</label>
            <select id="sample-product" value={sample?.id ?? ''} onChange={(event) => setSample(values.products.find((product) => product.id === event.target.value) ?? null)}>
              {values.products.map((product) => (
                <option key={product.id} value={product.id}>
                  {product.name}
                </option>
              ))}
            </select>
          </div>
        )}
        {!sample || !sampleInTarget ? (
          <p className="panel__detail">{values.targetKind === 'products' ? 'Agrega un producto para ver cómo se cobra.' : 'Busca un producto de ejemplo para ver cómo se cobra.'}</p>
        ) : !built.ok ? (
          <p className="panel__detail">Completa los datos marcados para ver el ejemplo.</p>
        ) : preview?.kind === 'problem' ? (
          <p className="panel__detail">{preview.message}</p>
        ) : preview?.kind === 'ok' ? (
          <div className="stack" data-testid="rule-preview">
            <p>
              {quantityText(preview.quantityMilli)} {UNIT_LABELS[sample.unit].toLowerCase()}
              {preview.quantityMilli === 1000 ? '' : 's'} de {sample.name}
              {preview.day !== today ? `, el ${formatDay(preview.day)}` : ', hoy'}:
            </p>
            {preview.discountCents > 0 ? (
              <p className="panel__value">
                <s>{formatCents(preview.baseCents)}</s> {formatCents(preview.amountCents)}{' '}
                <span className="pill pill--ok">Ahorra {formatCents(preview.discountCents)}</span>
              </p>
            ) : (
              <p className="panel__value">{formatCents(preview.baseCents)}, sin descuento</p>
            )}
            {preview.discountCents === 0 && !preview.beatenBy && (
              <p className="panel__detail">Con estos valores no baja el precio: un precio especial más alto que el normal no se aplica.</p>
            )}
            {preview.beatenBy && (
              <p className="notice" role="status">
                En la caja gana «{preview.beatenBy}», que tiene más prioridad o da más descuento. Esta no se sumaría.
              </p>
            )}
            {!values.active && <p className="panel__detail">Está en pausa: no se aplica hasta que la reanudes.</p>}
          </div>
        ) : null}
      </section>

      <div className="form__actions">
        <button type="submit" className="button" disabled={pending}>
          {pending ? 'Guardando…' : submitLabel}
        </button>
      </div>
    </form>
  );
}
