import { formatCents, MoneyError, parseCents, parseQuantity } from '@pos-saas/money';
import { useEffect, useState, type ReactElement } from 'react';

import { formatUnitCost, readUnitCost, unitCostText } from '../../shared/product-admin';
import {
  formatReceiptFolio,
  MAX_DOCUMENT_FOLIO_LENGTH,
  type ReceiptDifference,
  type ReceiptLineRequest,
  type ReceivingLine,
  type ReceivingSheet,
} from '../../shared/purchase-receipt';
import { formatFolio, MAX_ORDER_QUANTITY_MILLI, orderLineCents, type PurchasingApi } from '../../shared/supplier-order';
import { formatQuantity, formatSaleMoment, unitLabel } from '../sale/format';
import { Field, Message, useAction } from '../ui/form-parts';
import { keepNumeric } from '../ui/numeric';
import { useWindowKeys } from '../ui/use-window-keys';
import { describeRefusal, quantityInputText } from './order-form';
import { describeTraceProblem, EMPTY_TRACE, readTypedTrace, TraceInputs, type TypedTrace } from './trace-input';

interface ReceiveOrderScreenProps {
  readonly api: PurchasingApi;
  /** The owner needs no PIN, and a cashier has to type the one of an owner to record the receipt. */
  readonly isOwner: boolean;
  readonly orderId: string;
  /** Goes back to the order. */
  readonly onBack: () => void;
}

/** What was typed for one line of the order. */
interface TypedLine {
  readonly quantity: string;
  readonly cost: string;
  /** The lot or serials, for a followed product (F4-16, F4-17). */
  readonly trace?: TypedTrace;
}

/** What reading one typed line gave: nothing (it did not arrive), the line to record, or what to fix. */
type TypedReading = { readonly ok: true; readonly line: ReceiptLineRequest | null; readonly totalCents: number } | { readonly ok: false; readonly problem: string };

/**
 * Reads what was typed for a line: an empty or zero quantity means it did not arrive; otherwise the quantity needs up to 3
 * decimals (whole for pieces) and the real cost is needed. No decimal number is used: everything is whole numbers.
 *
 * @param line the line of the order
 * @param typed what the person typed
 * @returns the line to record, or the problem in Spanish
 */
export function readTypedLine(line: ReceivingLine, typed: TypedLine): TypedReading {
  let quantityMilli: number;
  try {
    quantityMilli = typed.quantity.trim() === '' ? 0 : parseQuantity(typed.quantity.trim(), line.unit).milli;
  } catch (error) {
    return { ok: false, problem: error instanceof MoneyError && error.code === 'fractional_piece' ? 'Las piezas van enteras.' : 'Escribe solo números, con hasta 3 decimales.' };
  }
  if (quantityMilli === 0) {
    return { ok: true, line: null, totalCents: 0 };
  }
  if (quantityMilli > MAX_ORDER_QUANTITY_MILLI) {
    return { ok: false, problem: 'Es demasiado: el máximo es 100,000 por renglón.' };
  }
  if (typed.cost.trim() === '') {
    return { ok: false, problem: 'Escribe el costo real, antes de IVA.' };
  }
  const cost = readUnitCost(typed.cost);
  if (!cost.ok) {
    return { ok: false, problem: cost.message };
  }
  const trace = readTypedTrace(line.tracking, typed.trace ?? EMPTY_TRACE, quantityMilli);
  if (!trace.ok) {
    return { ok: false, problem: trace.problem };
  }
  const { ok: _ok, ...traced } = trace;
  return {
    ok: true,
    line: { lineNumber: line.lineNumber, quantityMilli, unitCostE6: cost.unitCostE6, ...traced },
    totalCents: orderLineCents(cost.unitCostE6, quantityMilli),
  };
}

/**
 * Says a difference the way the owner reads it.
 *
 * @param difference what did not match
 * @returns a sentence in Spanish
 */
export function describeDifference(difference: ReceiptDifference): string {
  switch (difference.kind) {
    case 'short':
      return `${difference.description}: faltaron ${formatQuantity({ milli: difference.missingMilli, unit: difference.unit })}.`;
    case 'over':
      return `${difference.description}: llegaron ${formatQuantity({ milli: difference.extraMilli, unit: difference.unit })} de más.`;
    case 'cost': {
      const percent = `${Math.abs(difference.changeBasisPoints / 100).toFixed(2)} %`;
      return `${difference.description}: el costo ${difference.changeBasisPoints >= 0 ? 'subió' : 'bajó'} de ${formatUnitCost(difference.estimatedCostE6)} a ${formatUnitCost(difference.unitCostE6)} (${percent}).`;
    }
    case 'document':
      return `El documento dice ${formatCents(difference.documentSubtotalCents)} antes de IVA y lo recibido suma ${formatCents(difference.totalCents)}.`;
  }
}

/** What each line starts with: what is still missing, at the cost of the order. */
function startingLines(sheet: ReceivingSheet): Record<number, TypedLine> {
  return Object.fromEntries(
    sheet.lines.map((line) => [
      line.lineNumber,
      { quantity: line.pendingMilli === 0 ? '' : quantityInputText(line.pendingMilli, line.unit), cost: line.estimatedCostE6 === null ? '' : unitCostText(line.estimatedCostE6) },
    ]),
  );
}

/**
 * Receiving goods against a sent order (F2-13, RF-050): each line starts with what is still missing at the cost of the order,
 * and the person types what really arrived and its real cost before VAT, with the folio of the invoice or delivery note.
 * Recording it posts the stock at once; what came short, over or at another cost is shown, never refused. A partial delivery
 * is one receipt, and the rest is received later against the same order.
 *
 * @param props.api bridge of the purchase order
 * @param props.isOwner whether the person at the register is the owner
 * @param props.orderId the sent order
 * @param props.onBack goes back to the order
 * @returns the screen, to put inside a dialog
 */
export function ReceiveOrderScreen({ api, isOwner, orderId, onBack }: ReceiveOrderScreenProps): ReactElement {
  const [sheet, setSheet] = useState<ReceivingSheet | null>(null);
  const [typed, setTyped] = useState<Record<number, TypedLine>>({});
  const [documentFolio, setDocumentFolio] = useState('');
  const [documentSubtotal, setDocumentSubtotal] = useState('');
  const [pin, setPin] = useState('');
  const [showProblems, setShowProblems] = useState(false);
  const [recorded, setRecorded] = useState<{ readonly title: string; readonly differences: readonly string[] } | null>(null);
  const { isBusy, message, setMessage, run } = useAction();

  const load = async (): Promise<void> => {
    const result = await api.receivingSheet(orderId);
    if (result.status === 'ready') {
      setSheet(result.sheet);
      setTyped(startingLines(result.sheet));
    } else {
      setMessage(result.status === 'not_sent' ? 'Solo se recibe un pedido enviado.' : 'No encontramos el pedido.');
    }
  };

  useEffect(() => {
    run(load);
  }, []);

  const readings = sheet?.lines.map((line) => readTypedLine(line, typed[line.lineNumber] ?? { quantity: '', cost: '' })) ?? [];
  const totalCents = readings.reduce((sum, reading) => sum + (reading.ok ? reading.totalCents : 0), 0);

  const readSubtotal = (): number | null | 'invalid' => {
    if (documentSubtotal.trim() === '') {
      return null;
    }
    try {
      return parseCents(documentSubtotal.trim());
    } catch {
      return 'invalid';
    }
  };

  const record = (): void => {
    if (sheet === null) {
      return;
    }
    setShowProblems(true);
    if (readings.some((reading) => !reading.ok)) {
      setMessage('Revisa los renglones marcados.');
      return;
    }
    const lines = readings.flatMap((reading) => (reading.ok && reading.line !== null ? [reading.line] : []));
    if (lines.length === 0) {
      setMessage('Escribe lo que llegó de al menos un producto.');
      return;
    }
    const documentSubtotalCents = readSubtotal();
    if (documentSubtotalCents === 'invalid') {
      setMessage('Revisa el subtotal del documento: pesos con hasta 2 decimales, sin signo ni comas.');
      return;
    }
    if (!isOwner && pin === '') {
      setMessage('Pídele al dueño que escriba su PIN.');
      return;
    }
    run(async () => {
      const result = await api.recordReceipt({
        orderId,
        documentFolio: documentFolio.trim() === '' ? null : documentFolio.trim(),
        documentSubtotalCents,
        lines,
        ...(isOwner ? {} : { ownerPin: pin }),
      });
      setPin('');
      if (result.status === 'recorded') {
        const state = result.state === 'complete' ? 'El pedido quedó completo.' : 'Lo que falta queda pendiente en el pedido.';
        setRecorded({
          title: `Listo. ${formatReceiptFolio(result.receipt.folio)} entró al inventario por ${formatCents(result.receipt.totalCents)} antes de IVA. ${state}`,
          differences: result.differences.map(describeDifference),
        });
        setShowProblems(false);
        setDocumentFolio('');
        setDocumentSubtotal('');
        await load();
      } else if (result.status === 'empty') {
        setMessage('Escribe lo que llegó de al menos un producto.');
      } else if (result.status === 'not_sent' || result.status === 'not_found') {
        setMessage('Solo se recibe un pedido enviado.');
      } else if (result.status === 'trace_problem') {
        setMessage(describeTraceProblem(result.productName, result.problem));
      } else {
        setMessage(describeRefusal(result));
      }
    });
  };

  const change = (lineNumber: number, patch: Partial<TypedLine>): void =>
    setTyped((previous) => ({ ...previous, [lineNumber]: { ...(previous[lineNumber] ?? { quantity: '', cost: '' }), ...patch } }));

  useWindowKeys({ F2: record, Escape: onBack }, isBusy);

  return (
    <>
      <h2 id="order-title">{sheet === null ? 'Recibir mercancía' : `Recibir ${formatFolio(sheet.orderFolio)} · ${sheet.supplierName}`}</h2>
      <p>Escribe lo que llegó y su costo real antes de IVA. Lo que dejes vacío o en cero queda pendiente para otra entrega.</p>
      {sheet !== null && (
        <>
          <div className="receipt-document">
            <Field label="Folio de factura o remisión (opcional)" value={documentFolio} onChange={setDocumentFolio} maxLength={MAX_DOCUMENT_FOLIO_LENGTH} />
            <Field label="Subtotal del documento antes de IVA (opcional)" numeric="decimal" value={documentSubtotal} onChange={setDocumentSubtotal} maxLength={14} />
          </div>
          <table className="order-lines" aria-label="Lo que llegó">
            <thead>
              <tr>
                <th scope="col">Producto</th>
                <th scope="col">Pedido</th>
                <th scope="col">Ya llegó</th>
                <th scope="col">Falta</th>
                <th scope="col">Llegó ahora</th>
                <th scope="col">Costo real</th>
                <th scope="col">Importe</th>
              </tr>
            </thead>
            <tbody>
              {sheet.lines.map((line, index) => {
                const reading = readings[index];
                const problem = showProblems && reading !== undefined && !reading.ok ? reading.problem : undefined;
                const current = typed[line.lineNumber] ?? { quantity: '', cost: '' };
                return (
                  <tr key={line.lineNumber}>
                    <td>
                      {line.description}
                      {line.supplierCode !== null && <small>{line.supplierCode}</small>}
                    </td>
                    <td>{formatQuantity({ milli: line.orderedMilli, unit: line.unit })}</td>
                    <td>{line.receivedMilli === 0 ? '—' : formatQuantity({ milli: line.receivedMilli, unit: line.unit })}</td>
                    <td>{line.pendingMilli === 0 ? 'Nada' : formatQuantity({ milli: line.pendingMilli, unit: line.unit })}</td>
                    <td>
                      <input
                        className="order-input"
                        aria-label={`Llegó de ${line.description}`}
                        aria-invalid={problem === undefined ? undefined : true}
                        inputMode="decimal"
                        autoComplete="off"
                        maxLength={12}
                        value={current.quantity}
                        onChange={(event) => change(line.lineNumber, { quantity: keepNumeric(event.target.value, 'decimal') })}
                      />{' '}
                      {unitLabel(line.unit)}
                      <TraceInputs
                        tracking={line.tracking}
                        productName={line.description}
                        typed={current.trace ?? EMPTY_TRACE}
                        onChange={(patch) => change(line.lineNumber, { trace: { ...(current.trace ?? EMPTY_TRACE), ...patch } })}
                      />
                      {problem !== undefined && <small className="payment-field-problem">{problem}</small>}
                    </td>
                    <td>
                      <input
                        className="order-input"
                        aria-label={`Costo real de ${line.description}`}
                        inputMode="decimal"
                        autoComplete="off"
                        maxLength={16}
                        placeholder="Sin costo"
                        value={current.cost}
                        onChange={(event) => change(line.lineNumber, { cost: keepNumeric(event.target.value, 'decimal') })}
                      />
                      {line.estimatedCostE6 !== null && <small>Pedido a {formatUnitCost(line.estimatedCostE6)}</small>}
                    </td>
                    <td className="order-amount">{reading?.ok === true && reading.line !== null ? formatCents(reading.totalCents) : '—'}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <p className="order-amount">Total recibido antes de IVA: {formatCents(totalCents)}</p>
          {sheet.receipts.length > 0 && (
            <ul className="cash-actions" aria-label="Recepciones de este pedido">
              {sheet.receipts.map((receipt) => (
                <li key={receipt.id}>
                  {formatReceiptFolio(receipt.folio)} · {formatSaleMoment(receipt.receivedAt)} · {receipt.documentFolio ?? 'sin documento'} · {formatCents(receipt.totalCents)}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      {recorded !== null && (
        <div className="notice notice-info" role="status">
          <p>{recorded.title}</p>
          {recorded.differences.length > 0 && (
            <ul aria-label="Diferencias">
              {recorded.differences.map((text) => (
                <li key={text}>{text}</li>
              ))}
            </ul>
          )}
        </div>
      )}
      {!isOwner && sheet !== null && <Field label="PIN del dueño" numeric="integer" value={pin} onChange={setPin} type="password" maxLength={8} />}
      <Message text={message} />
      <div className="payment-actions">
        <button type="button" className="button" tabIndex={-1} onClick={onBack}>
          Volver <kbd>Esc</kbd>
        </button>
        <button type="button" className="button button-primary" tabIndex={-1} disabled={isBusy || sheet === null} onClick={record}>
          Guardar recepción <kbd>F2</kbd>
        </button>
      </div>
    </>
  );
}
