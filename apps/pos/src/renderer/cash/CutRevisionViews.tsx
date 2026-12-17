import { formatCents } from '@pos-saas/money';
import { useState, type ReactElement } from 'react';

import { compareCut, type ExpectedCut } from '../../shared/cash';
import { captureDayLabel } from '../../shared/capture-day';
import type { CutDetail, CutVersion, ReviseCutResult } from '../../shared/cut-revision';
import type { CutTicketApi } from '../../shared/cut-ticket';
import { readTypedCents } from '../checkout/amount-input';
import { Field, Message, useAction } from '../ui/form-parts';
import { useWindowKeys } from '../ui/use-window-keys';
import { CountConfirmation, CountStep, EMPTY_COUNT, readCount, type CountDraft, type ReadCount } from './CashCount';
import { Differences } from './cut-differences';

const MOMENT = new Intl.DateTimeFormat('es-MX', { dateStyle: 'medium', timeStyle: 'short' });

const VERSION_NAMES: Readonly<Record<CutVersion['kind'], string>> = { original: 'Corte original', correction: 'Corrección', redo: 'Anulado y rehecho' };

function amountText(cents: number): string {
  return (cents / 100).toFixed(2);
}

/**
 * Says why a revision was not saved.
 *
 * @param result what the register answered
 * @returns the message for the owner
 */
export function describeRevisionRefusal(result: Exclude<ReviseCutResult, { status: 'revised' }>): string {
  switch (result.status) {
    case 'not_found':
      return 'No se encontró ese corte.';
    case 'too_old':
      return 'Ese corte tiene más de 7 días: ya no se puede cambiar.';
    case 'unchanged':
      return 'Es el mismo conteo que ya tiene el corte; no hay nada que corregir.';
    case 'authorization_required':
      return 'Solo el dueño puede cambiar un corte. Escribe su PIN.';
    case 'wrong_pin':
      return `PIN del dueño incorrecto. Quedan ${result.attemptsLeft} intentos.`;
    case 'locked':
      return 'Demasiados intentos con el PIN del dueño. Espera unos minutos.';
  }
}

function PinField({ pin, onChange }: { readonly pin: string; readonly onChange: (pin: string) => void }): ReactElement {
  return <Field label="PIN del dueño" numeric="integer" value={pin} onChange={(value) => onChange(value.replace(/\D/g, ''))} type="password" maxLength={8} hint="Solo el dueño cambia un corte" />;
}

/**
 * Every version of a cut, oldest first: each one replaced says by which, so the original is never lost from sight.
 *
 * @param props.versions the original and its revisions
 * @returns the list
 */
export function CutVersions({ versions }: { readonly versions: readonly CutVersion[] }): ReactElement | null {
  if (versions.length < 2) {
    return null;
  }
  return (
    <section className="cut-versions" aria-label="Versiones del corte">
      <h3>Versiones de este corte</h3>
      <ol>
        {versions.map((version, index) => {
          const next = versions[index + 1];
          return (
            <li key={version.id} data-current={next === undefined}>
              <strong>
                {index + 1}. {VERSION_NAMES[version.kind]}
              </strong>
              {next !== undefined && <span className="cut-version-badge">{next.kind === 'redo' ? `Anulado: lo reemplaza la versión ${index + 2}` : `Corregido en la versión ${index + 2}`}</span>}
              {next === undefined && <span className="cut-version-badge cut-version-current">Vigente</span>}
              <br />
              {version.by}
              {version.authorizedBy !== null && version.authorizedBy !== version.by && ` (autorizó ${version.authorizedBy})`} · {MOMENT.format(new Date(version.at))} · Efectivo{' '}
              {formatCents(version.counted.cashCents)} · Tarjeta {formatCents(version.counted.cardCents)} · Transferencias {formatCents(version.counted.transferCents)}
              {version.reason !== null && (
                <>
                  <br />
                  Motivo: {version.reason}
                </>
              )}
            </li>
          );
        })}
      </ol>
    </section>
  );
}

interface RevisionViewProps {
  readonly cutTicketApi: CutTicketApi;
  readonly detail: CutDetail;
  readonly folio: string;
  /** True when the owner is signed in, who needs no PIN. */
  readonly isOwner: boolean;
  /** Called with the cut as it stands after the revision. */
  readonly onRevised: (detail: CutDetail) => void;
  readonly onBack: () => void;
}

/**
 * Corrects the totals a cut counted, with the reason (E1-78). What the cut expected never changes.
 *
 * @param props the cut, who is signed in, and where to go after
 * @returns the form
 */
export function CorrectCutView({ cutTicketApi, detail, folio, isOwner, onRevised, onBack }: RevisionViewProps): ReactElement {
  const [cashText, setCashText] = useState(amountText(detail.counted.cashCents));
  const [cardText, setCardText] = useState(amountText(detail.counted.cardCents));
  const [transferText, setTransferText] = useState(amountText(detail.counted.transferCents));
  const [reason, setReason] = useState('');
  const [pin, setPin] = useState('');
  const { isBusy, message, setMessage, run } = useAction();

  const counted: ExpectedCut | null = (() => {
    const cashCents = readTypedCents(cashText);
    const cardCents = readTypedCents(cardText);
    const transferCents = readTypedCents(transferText);
    return cashCents === null || cardCents === null || transferCents === null ? null : { cashCents, cardCents, transferCents };
  })();

  const submit = (): void => {
    if (counted === null) {
      setMessage('Escribe solo números, por ejemplo 500 o 500.50.');
    } else if (reason.trim() === '') {
      setMessage('Escribe el motivo de la corrección.');
    } else {
      run(async () => {
        const result = await cutTicketApi.revise({
          cutId: detail.cutId,
          kind: 'correction',
          cashCountedCents: counted.cashCents,
          cardCountedCents: counted.cardCents,
          transferCountedCents: counted.transferCents,
          reason: reason.trim(),
          ...(isOwner ? {} : { ownerPin: pin }),
        });
        if (result.status === 'revised') {
          onRevised(result.detail);
        } else {
          setMessage(describeRevisionRefusal(result));
        }
      });
    }
  };

  useWindowKeys({ F2: submit, Escape: onBack }, isBusy);

  return (
    <>
      <h2 id="cash-title">Corregir el corte {folio}</h2>
      <p>
        Corte del {captureDayLabel(detail.businessDay)}. Escribe lo que de verdad se contó. Lo esperado no cambia, y el conteo original se
        queda guardado.
      </p>
      <Field label="Efectivo contado" numeric="decimal" value={cashText} onChange={setCashText} autoFocus />
      <Field label="Tarjeta contada" numeric="decimal" value={cardText} onChange={setCardText} />
      <Field label="Transferencias contadas" numeric="decimal" value={transferText} onChange={setTransferText} />
      {counted !== null && <Differences comparison={compareCut(detail.expected, counted)} label="Corte con la corrección" />}
      <Field label="Motivo de la corrección" value={reason} onChange={setReason} maxLength={200} hint="Por ejemplo: un billete se quedó bajo la charola" />
      {!isOwner && <PinField pin={pin} onChange={setPin} />}
      <Message text={message} />
      <div className="payment-actions">
        <button type="button" className="button" tabIndex={-1} onClick={onBack}>
          Volver <kbd>Esc</kbd>
        </button>
        <button type="button" className="button button-primary" tabIndex={-1} disabled={isBusy} onClick={submit}>
          Guardar corrección <kbd>F2</kbd>
        </button>
      </div>
    </>
  );
}

/**
 * Voids a cut and counts it again from zero, bill by bill, with the same «¿El conteo es correcto?» as a new cut (E1-78).
 * The void and the new count are saved together, so the day never stays without a cut.
 *
 * @param props the cut, who is signed in, and where to go after
 * @returns the count, then its confirmation
 */
export function RedoCutView({ cutTicketApi, detail, folio, isOwner, onRevised, onBack }: RevisionViewProps): ReactElement {
  const [draft, setDraft] = useState<CountDraft>(EMPTY_COUNT);
  const [checking, setChecking] = useState<ReadCount | null>(null);
  const [reason, setReason] = useState('');
  const [pin, setPin] = useState('');
  const { isBusy, message, setMessage, run } = useAction();
  const title = `Anular y rehacer el corte ${folio}`;

  const review = (): void => {
    const read = readCount(draft);
    if ('problem' in read) {
      setMessage(read.problem);
    } else {
      setMessage(null);
      setChecking(read.count);
    }
  };

  const save = (count: ReadCount): void => {
    if (reason.trim() === '') {
      setMessage('Escribe por qué se anula el corte.');
      return;
    }
    run(async () => {
      const result = await cutTicketApi.revise({
        cutId: detail.cutId,
        kind: 'redo',
        counts: count.counts,
        cardCountedCents: count.cardCents,
        transferCountedCents: count.transferCents,
        reason: reason.trim(),
        ...(isOwner ? {} : { ownerPin: pin }),
      });
      if (result.status === 'revised') {
        onRevised(result.detail);
      } else {
        setMessage(describeRevisionRefusal(result));
      }
    });
  };

  if (checking !== null) {
    return (
      <CountConfirmation
        title={title}
        comparison={compareCut(detail.expected, { cashCents: checking.cashCents, cardCents: checking.cardCents, transferCents: checking.transferCents })}
        reason={reason}
        onReasonChange={setReason}
        reasonLabel="Motivo de la anulación"
        alwaysNeedsReason
        confirmLabel="Sí, anular y guardar"
        onConfirm={() => save(checking)}
        onRecount={() => {
          setMessage(null);
          setChecking(null);
        }}
        isBusy={isBusy}
        message={message}
      >
        {!isOwner && <PinField pin={pin} onChange={setPin} />}
      </CountConfirmation>
    );
  }
  return (
    <CountStep
      title={title}
      intro={`El corte del ${captureDayLabel(detail.businessDay)} se anula y se cuenta de nuevo. Solo cuenta lo de esa caja: lo vendido después no entra. El corte original se queda guardado.`}
      draft={draft}
      onChange={setDraft}
      onReview={review}
      onBack={onBack}
      isBusy={isBusy}
      message={message}
    />
  );
}
