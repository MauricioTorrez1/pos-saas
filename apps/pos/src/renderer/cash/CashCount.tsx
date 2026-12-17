import { formatCents } from '@pos-saas/money';
import type { ReactElement, ReactNode } from 'react';

import { countCash, DENOMINATIONS_CENTS } from '../../shared/cash';
import type { CutComparisonView } from '../../shared/cash-api';
import { readTypedCents } from '../checkout/amount-input';
import { Field, Message } from '../ui/form-parts';
import { useWindowKeys } from '../ui/use-window-keys';
import { Differences, formatDifference } from './cut-differences';

/** What the cashier typed while counting, kept as text so «Volver a contar» shows it again as it was. */
export interface CountDraft {
  /** How many of each bill and coin, keyed by its value in cents. */
  readonly counts: Readonly<Record<number, string>>;
  readonly cardText: string;
  readonly transferText: string;
}

export const EMPTY_COUNT: CountDraft = { counts: {}, cardText: '', transferText: '' };

/** A count read into numbers. */
export interface ReadCount {
  readonly counts: Readonly<Record<number, number>>;
  readonly cashCents: number;
  readonly cardCents: number;
  readonly transferCents: number;
}

/**
 * Reads what was typed in the count.
 *
 * @param draft the count as text
 * @returns the count in pieces and cents, or what is wrong with it
 */
export function readCount(draft: CountDraft): { readonly count: ReadCount } | { readonly problem: string } {
  const counts: Record<number, number> = {};
  for (const [denomination, text] of Object.entries(draft.counts)) {
    const count = text.trim() === '' ? 0 : Number(text);
    if (!Number.isSafeInteger(count) || count < 0) {
      return { problem: 'Cuenta los billetes y las monedas con números enteros.' };
    }
    counts[Number(denomination)] = count;
  }
  const cardCents = readTypedCents(draft.cardText);
  const transferCents = readTypedCents(draft.transferText);
  if (cardCents === null || transferCents === null) {
    return { problem: 'Escribe solo números, por ejemplo 500 o 500.50.' };
  }
  return { count: { counts, cashCents: countCash(counts), cardCents, transferCents } };
}

function countedCashOf(draft: CountDraft): number | null {
  const read = readCount({ ...draft, cardText: '', transferText: '' });
  return 'count' in read ? read.count.cashCents : null;
}

/**
 * The count of a cut: every bill and coin, and the totals of the card vouchers and the transfers. It only edits; the screen
 * that holds it decides what F2 does.
 *
 * @param props.draft what was typed so far
 * @param props.onChange called with the new draft on every key
 * @returns the fields
 */
export function CountFields({ draft, onChange }: { readonly draft: CountDraft; readonly onChange: (draft: CountDraft) => void }): ReactElement {
  const countedCash = countedCashOf(draft);
  return (
    <>
      <div className="cash-counts">
        {DENOMINATIONS_CENTS.map((denomination) => (
          <Field
            key={denomination}
            label={`${denomination >= 2000 ? 'Billetes de' : 'Monedas de'} ${formatCents(denomination).replace('.00', '')}`}
            value={draft.counts[denomination] ?? ''}
            onChange={(value) => onChange({ ...draft, counts: { ...draft.counts, [denomination]: value.replace(/\D/g, '') } })}
            autoFocus={denomination === DENOMINATIONS_CENTS[0]}
          />
        ))}
      </div>
      <p className="payment-folio">Efectivo contado: {countedCash === null ? '—' : formatCents(countedCash)}</p>
      <Field label="Total de vouchers de tarjeta" value={draft.cardText} onChange={(cardText) => onChange({ ...draft, cardText })} />
      <Field label="Total de transferencias recibidas" numeric="decimal" value={draft.transferText} onChange={(transferText) => onChange({ ...draft, transferText })} />
    </>
  );
}

/** Says, in one sentence, which forms of payment are off and by how much. */
function describeOff(comparison: CutComparisonView): string {
  const lines = [
    ['efectivo', comparison.cash],
    ['tarjeta', comparison.card],
    ['transferencias', comparison.transfer],
  ] as const;
  return lines
    .filter(([, line]) => line.differenceCents !== 0)
    .map(([name, line]) => `${formatDifference(line.differenceCents).toLowerCase()} en ${name}`)
    .join(', ');
}

interface CountConfirmationProps {
  readonly title: string;
  readonly comparison: CutComparisonView;
  /** The reason the screen asks for: of the difference when closing, of the change when voiding. */
  readonly reason: string;
  readonly onReasonChange: (reason: string) => void;
  readonly reasonLabel: string;
  /** True when the reason must be written even if the count balances, as when a cut is voided. */
  readonly alwaysNeedsReason?: boolean;
  readonly confirmLabel: string;
  readonly onConfirm: () => void;
  /** «Volver a contar»: back to the count, with what was typed. */
  readonly onRecount: () => void;
  readonly isBusy: boolean;
  readonly message: string | null;
  /** More fields, such as the PIN of the owner. */
  readonly children?: ReactNode;
}

/**
 * Asks «¿El conteo es correcto?» before a cut is saved (E1-78, ADR 0112): the bills, the card and the transfers against what
 * the sales say. A difference turns the question into a red warning and asks for its reason, so a miscount is caught by
 * counting again rather than written down.
 *
 * @param props what was counted against what was expected, the reason, and the two answers
 * @returns the confirmation
 */
export function CountConfirmation({
  title,
  comparison,
  reason,
  onReasonChange,
  reasonLabel,
  alwaysNeedsReason = false,
  confirmLabel,
  onConfirm,
  onRecount,
  isBusy,
  message,
  children,
}: CountConfirmationProps): ReactElement {
  useWindowKeys({ F2: onConfirm, Escape: onRecount }, isBusy);
  const needsReason = alwaysNeedsReason || !comparison.isBalanced;
  return (
    <>
      <h2 id="cash-title">{title}</h2>
      <p className="cut-confirm-question">¿El conteo es correcto?</p>
      <Differences comparison={comparison} label="Conteo contra lo esperado" />
      {comparison.isBalanced ? (
        <p className="notice notice-info" role="status" aria-label="Revisión del conteo">
          El conteo cuadra con lo esperado.
        </p>
      ) : (
        <p className="notice cut-confirm-alert" role="alert" aria-label="Revisión del conteo">
          No cuadra: {describeOff(comparison)}. Vuelve a contar los billetes, los vouchers y las transferencias antes de continuar. Si el
          conteo es correcto, escribe el motivo.
        </p>
      )}
      {needsReason && <Field label={reasonLabel} value={reason} onChange={onReasonChange} maxLength={200} autoFocus />}
      {children}
      <Message text={message} />
      <div className="payment-actions">
        <button type="button" className={comparison.isBalanced ? 'button' : 'button button-primary'} tabIndex={-1} onClick={onRecount}>
          Volver a contar <kbd>Esc</kbd>
        </button>
        <button type="button" className={comparison.isBalanced ? 'button button-primary' : 'button'} tabIndex={-1} disabled={isBusy} onClick={onConfirm}>
          {confirmLabel} <kbd>F2</kbd>
        </button>
      </div>
    </>
  );
}

interface CountStepProps {
  readonly title: string;
  readonly draft: CountDraft;
  readonly onChange: (draft: CountDraft) => void;
  /** F2: go on to «¿El conteo es correcto?». */
  readonly onReview: () => void;
  readonly onBack: () => void;
  readonly isBusy: boolean;
  readonly message: string | null;
  /** A line under the title, such as which cut is counted again. */
  readonly intro?: string;
}

/**
 * The count of a cut, before it is checked.
 *
 * @param props the title, what was typed, and where F2 and Esc go
 * @returns the count
 */
export function CountStep({ title, draft, onChange, onReview, onBack, isBusy, message, intro }: CountStepProps): ReactElement {
  useWindowKeys({ F2: onReview, Escape: onBack }, isBusy);
  return (
    <>
      <h2 id="cash-title">{title}</h2>
      <p>{intro ?? 'Cuenta lo que hay en el cajón, billete por billete, y lo que marcan los vouchers.'}</p>
      <CountFields draft={draft} onChange={onChange} />
      <Message text={message} />
      <div className="payment-actions">
        <button type="button" className="button" tabIndex={-1} onClick={onBack}>
          Volver <kbd>Esc</kbd>
        </button>
        <button type="button" className="button button-primary" tabIndex={-1} disabled={isBusy} onClick={onReview}>
          Revisar el conteo <kbd>F2</kbd>
        </button>
      </div>
    </>
  );
}
