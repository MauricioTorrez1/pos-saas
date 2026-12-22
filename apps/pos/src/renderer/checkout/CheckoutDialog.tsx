import { formatCents } from '@pos-saas/money';
import { useEffect, useLayoutEffect, useRef, useState, type ReactElement } from 'react';

import type { CreditRefusal } from '../../shared/accounts';
import { describePoints, type ClubApi, type PointsRefusal, type RedeemOptions } from '../../shared/club';
import type { CheckoutProblem, PendingSale, PosApi } from '../../shared/pos-api';
import { describePlan } from './amount-input';
import { describeReprint, REPRINT_FAILED } from './reprint-message';
import { CardFolios } from './CardFolios';
import { PaymentForm, type EnteredPayment } from './PaymentForm';
import { PrintQuestion } from './PrintQuestion';

const SAVE_FAILED = 'No se pudo registrar el cobro. Intenta de nuevo y, si sigue fallando, reinicia la caja.';
const PRINT_FAILED = 'No se pudo imprimir el ticket. La venta quedó registrada; puedes imprimirlo desde «Reimprimir» o desde Ventas.';
const CANCEL_FAILED = 'No se pudo cancelar la venta. Intenta de nuevo y, si sigue fallando, reinicia la caja.';

/** A part on credit the owner has to let through, with what was entered so it is sent again with the PIN. */
interface OwnerQuestion {
  readonly payment: EnteredPayment;
  readonly refusal: Extract<CreditRefusal, { status: 'credit_needs_owner' }>;
}

/**
 * Says why a part on credit was not let through (F2-09, ADR 0097).
 *
 * @param refusal the answer of the register
 * @returns the message for the cashier
 */
export function describeCreditRefusal(refusal: CreditRefusal): string {
  if (refusal.status === 'credit_refused') {
    return refusal.reason === 'no_customer' ? 'Para vender a crédito, asigna un cliente a la venta.' : 'Ese cliente fue borrado; no se le puede vender a crédito.';
  }
  const pinProblem =
    refusal.ownerRefusal === 'wrong_pin' ? ' El PIN no es correcto.' : refusal.ownerRefusal === 'locked' ? ' El PIN quedó bloqueado unos minutos.' : '';
  const why =
    refusal.reason === 'over_limit'
      ? `Debe ${formatCents(refusal.balanceCents)} y su límite es ${formatCents(refusal.creditLimitCents)}; esta venta lo pasa.`
      : 'No se ha podido confirmar su saldo con el servidor en los últimos minutos.';
  return `${why} Pide al dueño su PIN para autorizarlo.${pinProblem}`;
}

/**
 * Says why the part in points was not let through (F2-06, ADR 0101).
 *
 * @param refusal the answer of the register
 * @returns the message for the cashier
 */
export function describePointsRefusal(refusal: PointsRefusal): string {
  switch (refusal.reason) {
    case 'no_customer':
      return 'Para pagar con puntos, asigna el cliente a la venta.';
    case 'disabled':
      return 'Los puntos del club están apagados.';
    case 'not_whole_points':
      return 'Los puntos se canjean completos.';
    case 'over_balance':
      return `Solo tiene ${describePoints(refusal.balancePoints)}.`;
    case 'below_cost':
      return `En esta venta se pueden canjear hasta ${formatCents(refusal.maxCents)}: los puntos no bajan la venta del costo.`;
  }
}

interface Collected {
  readonly folio: string;
  readonly changeCents: number;
  readonly problems: readonly CheckoutProblem[];
  /** The local folio of each card (E1-83). */
  readonly cardFolios: readonly string[];
}

type Phase = { readonly kind: 'paying' } | ({ readonly kind: 'asking' } & Collected) | ({ readonly kind: 'done' } & Collected);

interface CheckoutDialogProps {
  readonly posApi: PosApi;
  /** The sale, already saved as pending (ADR 0010). */
  readonly sale: PendingSale;
  /** Called when the dialog is done, with whether the sale was collected. */
  readonly onFinished: (wasCollected: boolean) => void;
  /** The customer of the sale, who can take part of it on credit (F2-09). */
  readonly customerName?: string | null;
  /** The club, so a member can pay with points (F2-06). */
  readonly clubApi?: ClubApi;
}

/**
 * The payment screen. It opens on a sale that is already saved, so a power cut here is recovered at the next start. Esc
 * cancels that sale; F2 collects it, and then the dialog stays until the cashier has seen the change.
 *
 * @param props.posApi bridge to the main process
 * @param props.sale the saved sale
 * @param props.onFinished called once the sale was collected or cancelled
 * @param props.customerName the customer of the sale, if any
 * @param props.clubApi the club, so the customer can pay with points
 * @returns the dialog
 */
export function CheckoutDialog({ posApi, sale, onFinished, customerName = null, clubApi }: CheckoutDialogProps): ReactElement {
  const [phase, setPhase] = useState<Phase>({ kind: 'paying' });
  const [points, setPoints] = useState<RedeemOptions | null>(null);
  const [ownerQuestion, setOwnerQuestion] = useState<OwnerQuestion | null>(null);
  const [ownerPin, setOwnerPin] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const [isBusy, setIsBusy] = useState(false);
  const [reprintMessage, setReprintMessage] = useState<string | null>(null);
  // The folio the next card gets, so the cashier can type it in the terminal before charging (E1-83).
  const [nextCardFolio, setNextCardFolio] = useState<string | null>(null);
  const isWorking = useRef(false);
  const dialogRef = useRef<HTMLDialogElement>(null);

  // The form takes the keyboard when it appears, and a browser does not focus anything inside a closed dialog, so the
  // form is drawn only once the dialog is open.
  const [isOpen, setIsOpen] = useState(false);
  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog !== null && !dialog.open) {
      dialog.showModal();
    }
    setIsOpen(true);
  }, []);

  // A failure only leaves the folio out of the form: the store still gives it when the card is recorded.
  useEffect(() => {
    let isCurrent = true;
    posApi
      .peekCardFolio?.()
      .then((folio) => {
        if (isCurrent) {
          setNextCardFolio(folio);
        }
      })
      .catch(() => undefined);
    return () => {
      isCurrent = false;
    };
  }, [posApi]);

  // Without a customer there are no points; a failure only leaves the field out, the sale can still be collected.
  useEffect(() => {
    if (clubApi === undefined || customerName === null) {
      return;
    }
    let isCurrent = true;
    clubApi
      .redeemOptions(sale.id)
      .then((options) => {
        if (isCurrent) {
          setPoints(options);
        }
      })
      .catch(() => undefined);
    return () => {
      isCurrent = false;
    };
  }, [clubApi, customerName, sale.id]);

  const run = async (work: () => Promise<void>, failure: string): Promise<void> => {
    if (isWorking.current) {
      return;
    }
    isWorking.current = true;
    setIsBusy(true);
    setMessage(null);
    try {
      await work();
    } catch {
      setMessage(failure);
    } finally {
      isWorking.current = false;
      setIsBusy(false);
    }
  };

  const collect = (payment: EnteredPayment, pin?: string): Promise<void> =>
    run(async () => {
      const result = await posApi.checkoutSale({ saleId: sale.id, ...payment, ...(pin === undefined ? {} : { ownerPin: pin }) });
      if (result.status === 'completed') {
        setOwnerQuestion(null);
        const collected = { folio: result.folio, changeCents: result.changeCents, problems: result.problems, cardFolios: result.cardFolios ?? [] };
        setPhase(result.ticket === 'ask' ? { kind: 'asking', ...collected } : { kind: 'done', ...collected });
      } else if (result.status === 'payment_refused') {
        setMessage(describePlan(result.plan).text);
      } else if (result.status === 'points_refused') {
        setMessage(describePointsRefusal(result));
      } else if (result.status === 'credit_needs_owner') {
        setOwnerPin('');
        setOwnerQuestion({ payment, refusal: result });
      } else {
        setMessage(describeCreditRefusal(result));
      }
    }, SAVE_FAILED);

  // The sale is already recorded: whatever happens with the paper, the dialog only ends or shows why it did not print.
  const printTicket = (collected: Collected): Promise<void> =>
    run(async () => {
      try {
        const result = await posApi.printSaleTicket(sale.id);
        if (result.status === 'printed') {
          onFinished(true);
          return;
        }
        const problem = result.status === 'printer_failed' ? { device: 'printer', message: result.message } : null;
        setPhase({ kind: 'done', ...collected, problems: problem === null ? collected.problems : [...collected.problems, problem] });
        if (problem === null) {
          setReprintMessage(PRINT_FAILED);
        }
      } catch {
        setPhase({ kind: 'done', ...collected });
        setReprintMessage(PRINT_FAILED);
      }
    }, PRINT_FAILED);

  const reprint = async (): Promise<void> => {
    try {
      setReprintMessage(describeReprint(await posApi.reprintLastTicket()));
    } catch {
      setReprintMessage(REPRINT_FAILED);
    }
  };

  const cancelSale = (): Promise<void> =>
    run(async () => {
      await posApi.cancelPendingSale(sale.id);
      onFinished(false);
    }, CANCEL_FAILED);

  return (
    <dialog ref={dialogRef} className="payment" aria-labelledby="payment-title" closedby="none">
      <h2 id="payment-title">{phase.kind === 'paying' ? 'Cobrar' : phase.kind === 'asking' ? 'Venta registrada' : 'Venta cobrada'}</h2>
      <p className="payment-total">
        <span>Total</span>
        <output aria-label="Total a cobrar">{formatCents(sale.totalCents)}</output>
      </p>
      {phase.kind === 'paying' && ownerQuestion !== null && (
        <form
          className="payment-owner"
          aria-label="Autorizar crédito"
          onSubmit={(event) => {
            event.preventDefault();
            void collect(ownerQuestion.payment, ownerPin);
          }}
        >
          <p role="alert">{describeCreditRefusal(ownerQuestion.refusal)}</p>
          <label className="payment-field">
            <span>PIN del dueño</span>
            <input
              aria-label="PIN del dueño"
              type="password"
              inputMode="numeric"
              autoComplete="off"
              maxLength={8}
              value={ownerPin}
              onChange={(event) => setOwnerPin(event.target.value.replace(/\D/gu, ''))}
            />
          </label>
          <button type="submit" className="button button-primary" disabled={isBusy || ownerPin.length === 0}>
            Autorizar y cobrar
          </button>
        </form>
      )}
      {!isOpen ? null : phase.kind === 'paying' ? (
        <PaymentForm
          nextCardFolio={nextCardFolio}
          creditCustomerName={customerName}
          points={points}
          totalCents={sale.totalCents}
          isBusy={isBusy}
          onSubmit={(payment) => void collect(payment)}
          onBack={() => void cancelSale()}
          submitLabel="Cobrar"
          backLabel="Volver y cancelar la venta"
        />
      ) : phase.kind === 'asking' ? (
        <PrintQuestion
          folio={phase.folio}
          changeCents={phase.changeCents}
          problems={phase.problems}
          cardFolios={phase.cardFolios}
          isBusy={isBusy}
          onPrint={() => void printTicket({ folio: phase.folio, changeCents: phase.changeCents, problems: phase.problems, cardFolios: phase.cardFolios })}
          onSkip={() => onFinished(true)}
        />
      ) : (
        <DoneView
          folio={phase.folio}
          cardFolios={phase.cardFolios}
          changeCents={phase.changeCents}
          problems={phase.problems}
          reprintMessage={reprintMessage}
          onReprint={() => void reprint()}
          onContinue={() => onFinished(true)}
        />
      )}
      {message !== null && (
        <p className="notice" role="alert">
          {message}
        </p>
      )}
    </dialog>
  );
}

interface DoneViewProps {
  readonly folio: string;
  readonly cardFolios: readonly string[];
  readonly changeCents: number;
  readonly problems: readonly CheckoutProblem[];
  readonly reprintMessage: string | null;
  readonly onReprint: () => void;
  readonly onContinue: () => void;
}

/** Keeps the change on the screen while it is handed over. Enter or Esc starts the next sale, and F2 does not, so a double tap cannot hide the change. */
function DoneView({ folio, cardFolios, changeCents, problems, reprintMessage, onReprint, onContinue }: DoneViewProps): ReactElement {
  useLayoutEffect(() => {
    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Enter' || event.key === 'Escape') {
        event.preventDefault();
        onContinue();
      } else if (event.key === 'F8') {
        event.preventDefault();
        onReprint();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  });

  return (
    <div className="payment-done">
      <p className="payment-folio">Folio {folio}</p>
      <CardFolios folios={cardFolios} />
      <p className="payment-change" role="status" aria-label="Cambio a entregar">
        {changeCents === 0 ? 'Sin cambio' : `Entrega ${formatCents(changeCents)} de cambio`}
      </p>
      {problems.map((problem) => (
        <p key={problem.device} className="notice" role="alert">
          La venta quedó registrada, pero falló un aparato: {problem.message}
        </p>
      ))}
      {reprintMessage !== null && (
        <p className="notice notice-info" role="status">
          {reprintMessage}
        </p>
      )}
      <button type="button" className="button" tabIndex={-1} onClick={onReprint}>
        Reimprimir ticket <kbd>F8</kbd>
      </button>
      <button type="button" className="button button-primary" tabIndex={-1} onClick={onContinue}>
        Nueva venta <kbd>Enter</kbd>
      </button>
    </div>
  );
}
