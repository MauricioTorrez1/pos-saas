import { formatCents } from '@pos-saas/money';
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactElement } from 'react';
import { keepNumeric } from '../ui/numeric';

import { describePoints, type RedeemOptions } from '../../shared/club';
import { planPayments, type PaymentPlan, type PaymentTender } from '../../shared/payment-plan';
import { describePlan, readTypedCents } from './amount-input';
import { isTypingTarget, paymentKeyAction, QUICK_METHOD_KEYS, type QuickMethod } from './payment-keys';

const INVALID_AMOUNT = 'Escribe solo números, por ejemplo 50 o 50.00.';

/** What the form asks for, as the bridge expects it. */
export type EnteredPayment = PaymentTender;

interface PaymentFormProps {
  readonly totalCents: number;
  /** While true the keys do nothing, because the payment is being recorded. */
  readonly isBusy: boolean;
  /** Called with F2 when the payment can be recorded. */
  readonly onSubmit: (payment: EnteredPayment) => void;
  /** Called with Esc. */
  readonly onBack: () => void;
  readonly submitLabel: string;
  readonly backLabel: string;
  /** The customer of the sale; when given, part or all of it can go on their account (F2-09). */
  readonly creditCustomerName?: string | null;
  /** The points the customer can pay with (F2-06); when given, the form asks how many to use. */
  readonly points?: RedeemOptions | null;
  /** The local folio the next card gets (E1-83), shown while there is a card so it can be typed in the terminal. */
  readonly nextCardFolio?: string | null;
}

interface TypedPayment {
  readonly cashText: string;
  readonly transferText: string;
  readonly reference: string;
  readonly cardText: string;
  readonly folio: string;
  readonly accountText: string;
  readonly pointsText: string;
}

/** Reads the points typed: whole points only. Empty is 0; anything else is null. */
function readTypedPoints(text: string): number | null {
  const trimmed = text.trim();
  if (trimmed === '') {
    return 0;
  }
  return /^\d{1,9}$/u.test(trimmed) ? Number(trimmed) : null;
}

function toPlan(totalCents: number, typed: TypedPayment, pointValueCents: number): PaymentPlan | 'invalid' {
  const cashReceivedCents = readTypedCents(typed.cashText);
  const transferCents = readTypedCents(typed.transferText);
  const cardCents = readTypedCents(typed.cardText);
  const accountCents = readTypedCents(typed.accountText);
  const points = readTypedPoints(typed.pointsText);
  if (cashReceivedCents === null || transferCents === null || cardCents === null || accountCents === null || points === null) {
    return 'invalid';
  }
  const pointsCents = points * pointValueCents;
  return planPayments(totalCents, {
    cashReceivedCents,
    transfers: transferCents === 0 ? [] : [{ amountCents: transferCents, reference: typed.reference }],
    cards: cardCents === 0 ? [] : [{ amountCents: cardCents, reference: typed.folio }],
    ...(accountCents === 0 ? {} : { accountCents }),
    ...(pointsCents === 0 ? {} : { pointsCents }),
  });
}

const QUICK_METHODS: readonly { readonly method: QuickMethod; readonly label: string }[] = [
  { method: 'cash', label: 'Efectivo' },
  { method: 'card', label: 'Tarjeta' },
  { method: 'transfer', label: 'Transferencia' },
];

/**
 * Where the cashier says how a sale was paid: cash received, and a transfer with its reference (RF-014, RF-015). Only
 * function keys finish or cancel it, because the Enter at the end of a barcode scan must never charge a sale. Enter moves
 * to the next box. Cash is chosen when it opens, with the whole sale on it, and E, T and S choose cash, card or transfer
 * while the focus is outside the boxes (E1-84, ADR 0127): inside a box the letters belong to what is being typed.
 *
 * @param props.totalCents what the sale costs
 * @param props.isBusy whether the payment is being recorded
 * @param props.onSubmit receives what was entered once F2 is pressed on a payment that adds up
 * @param props.onBack called with Esc
 * @param props.submitLabel the action of F2, such as "Cobrar"
 * @param props.backLabel the action of Esc
 * @param props.creditCustomerName the customer of the sale, who may take part of it on credit with F8
 * @param props.points the points the customer can pay with, if any
 * @param props.nextCardFolio the local folio the next card gets, if known
 * @returns the form
 */
export function PaymentForm({ totalCents, isBusy, onSubmit, onBack, submitLabel, backLabel, creditCustomerName = null, points = null, nextCardFolio = null }: PaymentFormProps): ReactElement {
  const [typedCashText, setCashText] = useState('');
  const [typedTransferText, setTransferText] = useState('');
  const [reference, setReference] = useState('');
  const [typedCardText, setCardText] = useState('');
  const [folio, setFolio] = useState('');
  const [accountText, setAccountText] = useState('');
  const [pointsText, setPointsText] = useState('');
  // The chosen method takes whatever the rest leaves until the cashier types its amount.
  const [selected, setSelected] = useState<QuickMethod>('cash');
  const [isAutomatic, setIsAutomatic] = useState(true);
  const methodsRef = useRef<HTMLDivElement>(null);
  const cashRef = useRef<HTMLInputElement>(null);
  const transferRef = useRef<HTMLInputElement>(null);
  const referenceRef = useRef<HTMLInputElement>(null);
  const cardRef = useRef<HTMLInputElement>(null);
  const folioRef = useRef<HTMLInputElement>(null);
  const accountRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    focusSelectedMethod(methodsRef.current);
  }, []);

  const pointValueCents = points?.pointValueCents ?? 1;
  const typedPoints = readTypedPoints(pointsText) ?? 0;
  const pointsCents = typedPoints * pointValueCents;
  const quickTexts: Readonly<Record<QuickMethod, string>> = { cash: typedCashText, card: typedCardText, transfer: typedTransferText };
  const restFor = (method: QuickMethod): number => {
    const othersCents = (Object.keys(quickTexts) as QuickMethod[])
      .filter((other) => other !== method)
      .reduce((sum, other) => sum + (readTypedCents(quickTexts[other]) ?? 0), 0);
    return Math.max(totalCents - othersCents - (readTypedCents(accountText) ?? 0) - pointsCents, 0);
  };
  const shownText = (method: QuickMethod): string => (isAutomatic && selected === method ? centsToText(restFor(method)) : quickTexts[method]);
  const cashText = shownText('cash');
  const transferText = shownText('transfer');
  const cardText = shownText('card');
  const typed: TypedPayment = { cashText, transferText, reference, cardText, folio, accountText, pointsText };
  const plan = toPlan(totalCents, typed, pointValueCents);
  const pointsProblem =
    points === null || typedPoints === 0
      ? null
      : typedPoints > points.balancePoints
        ? `Solo tiene ${describePoints(points.balancePoints)}.`
        : pointsCents > points.maxCents
          ? `En esta venta se pueden canjear hasta ${formatCents(points.maxCents)}: los puntos no bajan la venta del costo.`
          : null;
  const description =
    plan === 'invalid'
      ? { tone: 'problem' as const, text: INVALID_AMOUNT }
      : pointsProblem !== null
        ? { tone: 'problem' as const, text: pointsProblem }
        : describePlan(plan);

  const submit = (): void => {
    if (plan !== 'invalid' && plan.status === 'ready' && pointsProblem === null) {
      const cards = plan.payments.flatMap((payment) =>
        payment.method === 'card_manual' ? [{ amountCents: payment.amountCents, reference: payment.reference }] : [],
      );
      onSubmit({
        cashReceivedCents: readTypedCents(cashText) ?? 0,
        transfers: plan.payments.flatMap((payment) =>
          payment.method === 'transfer' ? [{ amountCents: payment.amountCents, reference: payment.reference }] : [],
        ),
        // Only when there is a card payment, so a sale without one sends what it always sent.
        ...(cards.length === 0 ? {} : { cards }),
        ...(plan.payments.some((payment) => payment.method === 'account')
          ? { accountCents: plan.payments.reduce((sum, payment) => (payment.method === 'account' ? sum + payment.amountCents : sum), 0) }
          : {}),
        ...(pointsCents > 0 ? { pointsCents } : {}),
      });
    }
  };

  /**
   * Puts what the typed amounts leave on one method. Only the automatic amount moves: what the cashier typed by hand stays,
   * so 16 in cash and then T leaves the other $100 on the card.
   */
  const selectMethod = (method: QuickMethod): void => {
    setSelected(method);
    setIsAutomatic(true);
    ({ cash: setCashText, card: setCardText, transfer: setTransferText })[method]('');
    // A card and a transfer cannot be charged without their folio or reference, so the focus goes there.
    if (method === 'card') {
      folioRef.current?.focus();
    } else if (method === 'transfer') {
      referenceRef.current?.focus();
    } else {
      focusSelectedMethod(methodsRef.current, method);
    }
  };
  /** Typing an amount by hand ends the automatic amount of the chosen method. */
  const typeAmount = (method: QuickMethod, text: string): void => {
    if (method === selected) {
      setIsAutomatic(false);
    }
    ({ cash: setCashText, card: setCardText, transfer: setTransferText })[method](text);
  };
  /** A digit typed outside the boxes starts the cash received over what was there, as when the box had the focus. */
  const startCash = (digit: string): void => {
    setSelected('cash');
    setIsAutomatic(false);
    setCashText(keepNumeric(digit, 'decimal'));
    cashRef.current?.focus();
  };
  const fillAccount = (): void => {
    if (creditCustomerName === null) {
      return;
    }
    // The automatic amount of the chosen method gives way to the credit, so F8 takes the whole sale.
    const manualCents = (method: QuickMethod): number => (isAutomatic && selected === method ? 0 : (readTypedCents(quickTexts[method]) ?? 0));
    const otherCents = manualCents('cash') + manualCents('transfer') + manualCents('card') + pointsCents;
    setAccountText(centsToText(Math.max(totalCents - otherCents, 0)));
    accountRef.current?.focus();
  };

  // On the window, because a click on the backdrop leaves the keyboard outside the form. It runs after every render so
  // the keys always act on what is on the screen.
  useLayoutEffect(() => {
    const handleKeyDown = (event: globalThis.KeyboardEvent): void => {
      const actions: Readonly<Record<string, (() => void) | undefined>> = { F2: submit, F8: fillAccount, Escape: onBack };
      const quick = isTypingTarget(document.activeElement) ? null : paymentKeyAction(event);
      const action =
        actions[event.key] ?? (quick === null ? undefined : quick.kind === 'select' ? () => selectMethod(quick.method) : () => startCash(quick.text));
      if (action === undefined) {
        return;
      }
      event.preventDefault();
      if (!isBusy) {
        action();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  });

  // The last box sends the focus back to the methods, where the letters work again.
  const moveOnEnter = (next: HTMLInputElement | null) => (event: KeyboardEvent): void => {
    if (event.key === 'Enter') {
      event.preventDefault();
      if (next === null) {
        focusSelectedMethod(methodsRef.current);
      } else {
        next.focus();
      }
    }
  };

  return (
    <div className="payment-form">
      <div ref={methodsRef} className="payment-methods" role="radiogroup" aria-label="Forma de pago">
        {QUICK_METHODS.map(({ method, label }) => (
          <button
            key={method}
            type="button"
            role="radio"
            className="payment-method"
            aria-label={label}
            aria-checked={selected === method}
            aria-keyshortcuts={QUICK_METHOD_KEYS[method]}
            tabIndex={selected === method ? 0 : -1}
            data-method={method}
            disabled={isBusy}
            onClick={() => selectMethod(method)}
          >
            {label} <kbd>{QUICK_METHOD_KEYS[method]}</kbd>
          </button>
        ))}
      </div>
      <label className="payment-field">
        <span>Efectivo recibido</span>
        <input
          ref={cashRef}
          aria-label="Efectivo recibido"
          type="text"
          inputMode="decimal"
          autoComplete="off"
          spellCheck={false}
          value={cashText}
          onChange={(event) => typeAmount('cash', keepNumeric(event.target.value, 'decimal'))}
          onKeyDown={moveOnEnter(transferRef.current)}
        />
      </label>
      <label className="payment-field">
        <span>Transferencia</span>
        <input
          ref={transferRef}
          aria-label="Transferencia"
          type="text"
          inputMode="decimal"
          autoComplete="off"
          spellCheck={false}
          value={transferText}
          onChange={(event) => typeAmount('transfer', keepNumeric(event.target.value, 'decimal'))}
          onKeyDown={moveOnEnter(referenceRef.current)}
        />
      </label>
      <label className="payment-field">
        <span>Referencia de la transferencia</span>
        <input
          ref={referenceRef}
          aria-label="Referencia de la transferencia"
          type="text"
          autoComplete="off"
          spellCheck={false}
          maxLength={60}
          value={reference}
          onChange={(event) => setReference(event.target.value)}
          onKeyDown={moveOnEnter(cardRef.current)}
        />
      </label>
      <label className="payment-field">
        <span>Tarjeta (terminal aparte)</span>
        <input
          ref={cardRef}
          aria-label="Tarjeta"
          type="text"
          inputMode="decimal"
          autoComplete="off"
          spellCheck={false}
          value={cardText}
          onChange={(event) => typeAmount('card', keepNumeric(event.target.value, 'decimal'))}
          onKeyDown={moveOnEnter(folioRef.current)}
        />
        {nextCardFolio !== null && (readTypedCents(cardText) ?? 0) > 0 && (
          <small aria-label="Folio local de la tarjeta">
            Folio local <strong>{nextCardFolio}</strong>: tecléalo en la terminal como referencia. Sale en el ticket.
          </small>
        )}
      </label>
      <label className="payment-field">
        <span>Folio de la terminal</span>
        <input
          ref={folioRef}
          aria-label="Folio de la terminal"
          type="text"
          autoComplete="off"
          spellCheck={false}
          maxLength={60}
          value={folio}
          onChange={(event) => setFolio(event.target.value)}
          onKeyDown={moveOnEnter(creditCustomerName === null ? null : accountRef.current)}
        />
      </label>
      {creditCustomerName !== null && (
        <label className="payment-field">
          <span>A crédito de {creditCustomerName}</span>
          <input
            ref={accountRef}
            aria-label="A crédito"
            type="text"
            inputMode="decimal"
            autoComplete="off"
            spellCheck={false}
            value={accountText}
            onChange={(event) => setAccountText(keepNumeric(event.target.value, 'decimal'))}
            onKeyDown={moveOnEnter(null)}
          />
          <kbd>F8</kbd>
          <small>Todo a crédito</small>
        </label>
      )}
      {points !== null && (
        <label className="payment-field">
          <span>Puntos a canjear</span>
          <input
            aria-label="Puntos a canjear"
            type="text"
            inputMode="numeric"
            autoComplete="off"
            spellCheck={false}
            value={pointsText}
            onChange={(event) => setPointsText(keepNumeric(event.target.value, 'integer'))}
          />
          <small>
            Tiene {describePoints(points.balancePoints)} de {formatCents(points.pointValueCents)} cada uno; en esta venta hasta {formatCents(points.maxCents)}
            {pointsCents > 0 ? `. Se canjean ${formatCents(pointsCents)}.` : '.'}
          </small>
        </label>
      )}
      <p className="payment-status" role="status" aria-label="Estado del cobro" data-tone={description.tone}>
        {description.text}
      </p>
      <div className="payment-actions">
        <button type="button" className="button" tabIndex={-1} onClick={onBack} disabled={isBusy}>
          {backLabel} <kbd>Esc</kbd>
        </button>
        <button
          type="button"
          className="button button-primary"
          tabIndex={-1}
          onClick={submit}
          disabled={isBusy || description.tone !== 'ready'}
        >
          {submitLabel} <kbd>F2</kbd>
        </button>
      </div>
    </div>
  );
}

/**
 * Puts the focus on the chosen method, so the letters and the digits are read by the form and not by a box.
 *
 * @param group the group of methods
 * @param method the method to focus, or the one that is checked
 */
function focusSelectedMethod(group: HTMLDivElement | null, method?: QuickMethod): void {
  const selector = method === undefined ? '[aria-checked="true"]' : `[data-method="${method}"]`;
  group?.querySelector<HTMLButtonElement>(selector)?.focus();
}

/** A box that shows an amount the way a person types it: "50" or "40.94". */
function centsToText(cents: number): string {
  return formatCents(cents).replace(/[$,]/g, '').replace(/\.00$/, '');
}
