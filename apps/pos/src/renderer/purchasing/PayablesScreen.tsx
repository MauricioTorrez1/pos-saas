import { formatCents, parseCents } from '@pos-saas/money';
import { useEffect, useState, type ReactElement } from 'react';

import { formatReceiptFolio } from '../../shared/purchase-receipt';
import { formatFolio, type PurchasingApi } from '../../shared/supplier-order';
import {
  AGING_BUCKETS,
  MAX_PAYMENT_REFERENCE_LENGTH,
  MAX_SUPPLIER_PAYMENT_CENTS,
  type AgingBucket,
  type Payable,
  type PayablesReport,
  type SupplierPaymentMethod,
  type SupplierStatement,
} from '../../shared/supplier-payable';
import { formatSaleMoment } from '../sale/format';
import { Field, Message, SelectField, useAction } from '../ui/form-parts';
import { useWindowKeys } from '../ui/use-window-keys';
import { describeRefusal } from './order-form';

/** The heading of each bucket of the aging. */
export const BUCKET_LABELS: Readonly<Record<AgingBucket, string>> = {
  current: 'Por vencer',
  days_1_30: '1 a 30 días',
  days_31_60: '31 a 60 días',
  days_61_90: '61 a 90 días',
  over_90: 'Más de 90 días',
};

const METHOD_OPTIONS: readonly { readonly value: SupplierPaymentMethod; readonly label: string }[] = [
  { value: 'transfer', label: 'Transferencia (no sale de la caja)' },
  { value: 'cash', label: 'Efectivo de la caja (cuenta en el corte)' },
];

/**
 * Says when a payable is due, the way the owner reads it.
 *
 * @param payable what is owed for one receipt
 * @returns such as "vence el 2026-12-31", "vence hoy" or "vencida hace 5 días"
 */
export function describeDue(payable: Pick<Payable, 'dueDay' | 'daysOverdue'>): string {
  if (payable.daysOverdue < 0) {
    return `vence el ${payable.dueDay}`;
  }
  if (payable.daysOverdue === 0) {
    return 'vence hoy';
  }
  return `vencida hace ${payable.daysOverdue} ${payable.daysOverdue === 1 ? 'día' : 'días'}`;
}

/**
 * Reads the amount typed for a payment.
 *
 * @param text what the person typed
 * @param balanceCents what is still owed of the receipt
 * @returns the amount in cents, or the problem in Spanish
 */
export function readPaymentAmount(text: string, balanceCents: number): { readonly ok: true; readonly amountCents: number } | { readonly ok: false; readonly problem: string } {
  let amountCents: number;
  try {
    amountCents = parseCents(text.trim());
  } catch {
    return { ok: false, problem: 'Escribe el importe en pesos, con hasta 2 decimales.' };
  }
  if (amountCents < 1 || amountCents > MAX_SUPPLIER_PAYMENT_CENTS) {
    return { ok: false, problem: 'Escribe un importe mayor que cero.' };
  }
  if (amountCents > balanceCents) {
    return { ok: false, problem: `Solo se deben ${formatCents(balanceCents)} de esa recepción.` };
  }
  return { ok: true, amountCents };
}

/**
 * Writes cents the way the amount box takes them, with whole numbers only.
 *
 * @param cents an amount in cents, zero or above
 * @returns such as "1234.50"
 */
export function amountText(cents: number): string {
  const remainder = cents % 100;
  return `${(cents - remainder) / 100}.${String(remainder).padStart(2, '0')}`;
}

interface PayablesScreenProps {
  readonly api: PurchasingApi;
  /** The owner needs no PIN, and a cashier has to type the one of an owner to pay. */
  readonly isOwner: boolean;
  readonly onBack: () => void;
}

/**
 * The accounts payable to suppliers (F2-14, ADR 0092): what is owed to each supplier by how long it is past due, the
 * statement of one supplier with its running balance, and the payment of a receipt in cash from the drawer, which counts in
 * the cut, or by transfer, which does not. It works with no internet.
 *
 * @param props.api bridge of the purchases
 * @param props.isOwner whether the person at the register is the owner
 * @param props.onBack goes back to the orders
 * @returns the screen, to put inside a dialog
 */
export function PayablesScreen({ api, isOwner, onBack }: PayablesScreenProps): ReactElement {
  const [report, setReport] = useState<PayablesReport | null>(null);
  const [statement, setStatement] = useState<SupplierStatement | null>(null);
  const [paying, setPaying] = useState<Payable | null>(null);
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState<SupplierPaymentMethod>('transfer');
  const [reference, setReference] = useState('');
  const [pin, setPin] = useState('');
  const { isBusy, message, setMessage, run } = useAction();

  const loadReport = async (): Promise<void> => setReport(await api.payablesReport());

  useEffect(() => run(loadReport), []);

  const openStatement = (supplierId: string): void =>
    run(async () => {
      setStatement(await api.supplierStatement(supplierId));
      setPaying(null);
      setMessage(null);
    });

  const startPaying = (payable: Payable): void => {
    setPaying(payable);
    setAmount(amountText(payable.balanceCents));
    setReference('');
    setMessage(null);
  };

  const pay = (): void => {
    if (paying === null || statement === null) {
      return;
    }
    const read = readPaymentAmount(amount, paying.balanceCents);
    if (!read.ok) {
      setMessage(read.problem);
      return;
    }
    if (!isOwner && pin === '') {
      setMessage('Pídele al dueño que escriba su PIN.');
      return;
    }
    run(async () => {
      const trimmed = reference.trim();
      const result = await api.paySupplier({
        receiptId: paying.receiptId,
        amountCents: read.amountCents,
        method,
        reference: trimmed === '' ? null : trimmed,
        ...(isOwner ? {} : { ownerPin: pin }),
      });
      setPin('');
      switch (result.status) {
        case 'paid':
          setPaying(null);
          setStatement(await api.supplierStatement(statement.supplierId));
          await loadReport();
          setMessage(
            `Listo: ${formatCents(read.amountCents)} a ${formatReceiptFolio(result.payable.receiptFolio)}${method === 'cash' ? ', salieron de la caja' : ''}. Quedan ${formatCents(result.payable.balanceCents)}.`,
          );
          return;
        case 'not_found':
          setMessage('Esa recepción ya no está.');
          return;
        case 'over_balance':
          setMessage(`Solo se deben ${formatCents(result.balanceCents)} de esa recepción.`);
          return;
        case 'no_session':
          setMessage('Para pagar en efectivo abre la caja primero, porque el dinero sale de ella. O págalo por transferencia.');
          return;
        default:
          setMessage(describeRefusal(result));
      }
    });
  };

  const back = (): void => {
    if (paying !== null) {
      setPaying(null);
    } else if (statement !== null) {
      setStatement(null);
      setMessage(null);
    } else {
      onBack();
    }
  };

  useWindowKeys({ F2: paying === null ? undefined : pay, Escape: back }, isBusy);

  return (
    <>
      <h2 id="order-title">{statement === null ? 'Cuentas por pagar' : `Cuenta de ${statement.supplierName}`}</h2>
      {statement === null ? (
        <>
          <p>Lo que debes a cada proveedor por lo que has recibido, con IVA, según cuánto lleva vencido. Cada recepción vence según los días de crédito del proveedor.</p>
          {report !== null && report.suppliers.length === 0 && <p className="order-empty">No le debes nada a ningún proveedor.</p>}
          {report !== null && report.suppliers.length > 0 && (
            <table className="order-lines" aria-label="Antigüedad de saldos">
              <thead>
                <tr>
                  <th scope="col">Proveedor</th>
                  {AGING_BUCKETS.map((bucket) => (
                    <th key={bucket} scope="col">
                      {BUCKET_LABELS[bucket]}
                    </th>
                  ))}
                  <th scope="col">Saldo</th>
                </tr>
              </thead>
              <tbody>
                {report.suppliers.map((supplier) => (
                  <tr key={supplier.supplierId}>
                    <td>
                      <button type="button" className="button" disabled={isBusy} onClick={() => openStatement(supplier.supplierId)}>
                        {supplier.supplierName}
                      </button>
                    </td>
                    {AGING_BUCKETS.map((bucket) => (
                      <td key={bucket} className="order-amount">
                        {supplier.buckets[bucket] === 0 ? '—' : formatCents(supplier.buckets[bucket])}
                      </td>
                    ))}
                    <td className="order-amount">{formatCents(supplier.balanceCents)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <th scope="row">Total</th>
                  {AGING_BUCKETS.map((bucket) => (
                    <td key={bucket} className="order-amount">
                      {formatCents(report.totals[bucket])}
                    </td>
                  ))}
                  <td className="order-amount">{formatCents(report.balanceCents)}</td>
                </tr>
              </tfoot>
            </table>
          )}
        </>
      ) : (
        <>
          <p>
            {statement.paymentTermsDays === 0 ? 'Pago al recibir' : `${statement.paymentTermsDays} días de crédito`}. Saldo: <strong>{formatCents(statement.balanceCents)}</strong>.
          </p>
          {statement.openPayables.length === 0 ? (
            <p className="order-empty">Esta cuenta está pagada.</p>
          ) : (
            <table className="order-lines" aria-label="Por pagar">
              <thead>
                <tr>
                  <th scope="col">Recepción</th>
                  <th scope="col">Recibida</th>
                  <th scope="col">Vence</th>
                  <th scope="col">Importe</th>
                  <th scope="col">Pagado</th>
                  <th scope="col">Saldo</th>
                </tr>
              </thead>
              <tbody>
                {statement.openPayables.map((payable) => (
                  <tr key={payable.receiptId} className={payable.daysOverdue > 0 ? 'reorder-urgent' : undefined}>
                    <td>
                      <button type="button" className="button" disabled={isBusy} onClick={() => startPaying(payable)}>
                        Pagar {formatReceiptFolio(payable.receiptFolio)}
                      </button>{' '}
                      {[formatFolio(payable.orderFolio), payable.documentFolio].filter((part) => part !== null).join(' · ')}
                    </td>
                    <td>{payable.receivedDay}</td>
                    <td>{describeDue(payable)}</td>
                    <td className="order-amount">{formatCents(payable.amountCents)}</td>
                    <td className="order-amount">{formatCents(payable.paidCents)}</td>
                    <td className="order-amount">{formatCents(payable.balanceCents)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {paying !== null && (
            <section className="receipt-document" aria-label={`Pago de ${formatReceiptFolio(paying.receiptFolio)}`}>
              <h3>
                Pago de {formatReceiptFolio(paying.receiptFolio)} · saldo {formatCents(paying.balanceCents)}
              </h3>
              <Field label="Importe" numeric="decimal" value={amount} onChange={setAmount} autoFocus />
              <SelectField label="Forma de pago" value={method} onChange={setMethod} options={METHOD_OPTIONS} />
              <Field label="Referencia (opcional)" value={reference} onChange={setReference} maxLength={MAX_PAYMENT_REFERENCE_LENGTH} />
              {!isOwner && <Field label="PIN del dueño" numeric="integer" value={pin} onChange={setPin} type="password" maxLength={8} />}
            </section>
          )}
          {statement.rows.length > 0 && (
            <table className="order-lines" aria-label="Estado de cuenta">
              <thead>
                <tr>
                  <th scope="col">Fecha</th>
                  <th scope="col">Movimiento</th>
                  <th scope="col">Cargo</th>
                  <th scope="col">Abono</th>
                  <th scope="col">Saldo</th>
                </tr>
              </thead>
              <tbody>
                {statement.rows.map((row, index) => (
                  <tr key={index}>
                    <td>{formatSaleMoment(row.occurredAt)}</td>
                    <td>{row.description}</td>
                    <td className="order-amount">{row.chargeCents === 0 ? '' : formatCents(row.chargeCents)}</td>
                    <td className="order-amount">{row.paymentCents === 0 ? '' : formatCents(row.paymentCents)}</td>
                    <td className="order-amount">{formatCents(row.balanceCents)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </>
      )}
      <Message text={message} />
      <div className="payment-actions">
        <button type="button" className="button" tabIndex={-1} onClick={back}>
          Volver <kbd>Esc</kbd>
        </button>
        {paying !== null && (
          <button type="button" className="button button-primary" tabIndex={-1} disabled={isBusy} onClick={pay}>
            Guardar pago <kbd>F2</kbd>
          </button>
        )}
      </div>
    </>
  );
}
