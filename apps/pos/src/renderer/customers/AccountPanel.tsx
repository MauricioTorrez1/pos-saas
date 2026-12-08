import { formatCents } from '@pos-saas/money';
import { useEffect, useState, type ReactElement } from 'react';

import {
  COLLECTED_METHOD_WORDS,
  COLLECTED_METHODS,
  type AccountStatement,
  type AccountsApi,
  type AgingBuckets,
  type CollectedMethod,
  type OwnerRefused,
  type PrintStatementResult,
} from '../../shared/accounts';
import { readTypedCents } from '../checkout/amount-input';
import { Field, Message, SelectField, useAction } from '../ui/form-parts';

const ENTRY_WORDS = { charge: 'Compra a crédito', payment: 'Abono', refund: 'Devolución' } as const;
const METHOD_OPTIONS = COLLECTED_METHODS.map((value) => ({ value, label: COLLECTED_METHOD_WORDS[value] }));

/**
 * Says why the owner did not let something through.
 *
 * @param refusal the answer of the register
 * @returns the message for the cashier
 */
export function describeOwnerRefusal(refusal: OwnerRefused): string {
  switch (refusal.status) {
    case 'authorization_required':
      return 'Hace falta el PIN del dueño.';
    case 'wrong_pin':
      return `PIN incorrecto. Quedan ${String(refusal.attemptsLeft)} intentos.`;
    case 'locked':
      return 'Demasiados intentos con el PIN. Espera unos minutos.';
  }
}

/**
 * Says what happened with the printed statement.
 *
 * @param result the answer of the register
 * @returns the message for the cashier
 */
export function describeStatementPrint(result: PrintStatementResult): string {
  switch (result.status) {
    case 'printed':
      return 'Estado de cuenta impreso.';
    case 'not_found':
      return 'Ese cliente ya no existe.';
    case 'no_printer':
      return 'No hay impresora de tickets configurada.';
    case 'printer_failed':
      return `No se pudo imprimir: ${result.message}`;
  }
}

/**
 * The balance by age, as one line per bucket.
 *
 * @param props.buckets what is owed by age
 * @returns the list
 */
export function AgingList({ buckets }: { readonly buckets: AgingBuckets }): ReactElement {
  return (
    <dl className="customer-detail" aria-label="Saldo por antigüedad">
      <dt>0 a 30 días</dt>
      <dd>{formatCents(buckets.upTo30Cents)}</dd>
      <dt>31 a 60 días</dt>
      <dd>{formatCents(buckets.upTo60Cents)}</dd>
      <dt>61 a 90 días</dt>
      <dd>{formatCents(buckets.upTo90Cents)}</dd>
      <dt>Más de 90 días</dt>
      <dd>{formatCents(buckets.over90Cents)}</dd>
    </dl>
  );
}

interface AccountPanelProps {
  readonly api: AccountsApi;
  readonly customerId: string;
  /** Whether the person signed in is an owner; anyone else types the PIN of an owner to change the limit. */
  readonly isOwner: boolean;
  readonly onBack: () => void;
}

type Editing = { readonly kind: 'none' } | { readonly kind: 'payment' } | { readonly kind: 'limit' };

/**
 * The credit of one customer at the register (F2-09, F2-10): limit, balance, what is still available, the balance by
 * age and every movement. Anyone takes a payment on account; changing the limit needs an owner. It shows no personal
 * data besides the name, so a cashier can open it to collect.
 *
 * @param props.api the bridge of the accounts
 * @param props.customerId the customer
 * @param props.isOwner whether the person signed in is an owner
 * @param props.onBack returns to the list
 * @returns the panel
 */
export function AccountPanel({ api, customerId, isOwner, onBack }: AccountPanelProps): ReactElement {
  const [statement, setStatement] = useState<AccountStatement | null | undefined>(undefined);
  const [editing, setEditing] = useState<Editing>({ kind: 'none' });
  const [amountText, setAmountText] = useState('');
  const [method, setMethod] = useState<CollectedMethod>('cash');
  const [reference, setReference] = useState('');
  const [limitText, setLimitText] = useState('');
  const [pin, setPin] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const { isBusy, message, setMessage, run } = useAction();

  const reload = (): Promise<void> => api.statement(customerId).then(setStatement);

  useEffect(() => {
    let isCurrent = true;
    api
      .statement(customerId)
      .then((found) => isCurrent && setStatement(found))
      .catch(() => isCurrent && setStatement(null));
    return () => {
      isCurrent = false;
    };
  }, [api, customerId]);

  if (statement === undefined) {
    return <p className="empty">Cargando la cuenta…</p>;
  }
  if (statement === null) {
    return (
      <section aria-label="Cuenta del cliente">
        <p className="empty">Ese cliente ya no existe.</p>
        <button type="button" className="button" onClick={onBack}>
          Volver
        </button>
      </section>
    );
  }

  const pay = (): void =>
    run(async () => {
      const amountCents = readTypedCents(amountText);
      if (amountCents === null || amountCents === 0) {
        setMessage('Escribe el importe del abono, por ejemplo 200 o 200.50.');
        return;
      }
      const result = await api.recordPayment({ customerId, amountCents, method, reference: method === 'cash' ? null : reference });
      if (result.status === 'recorded') {
        setNotice(`Abono de ${formatCents(amountCents)} registrado. Saldo: ${formatCents(result.balanceCents)}.`);
        setEditing({ kind: 'none' });
        setAmountText('');
        setReference('');
        await reload();
      } else if (result.status === 'invalid') {
        setMessage(result.message);
      } else if (result.status === 'cash_closed') {
        setMessage('Abre la caja para recibir abonos.');
      } else {
        setMessage('Ese cliente ya no existe.');
      }
    });

  const saveLimit = (): void =>
    run(async () => {
      const creditLimitCents = readTypedCents(limitText);
      if (creditLimitCents === null) {
        setMessage('Escribe el límite, por ejemplo 5000. Con 0 el cliente no compra a crédito.');
        return;
      }
      const result = await api.setLimit({ customerId, creditLimitCents, expectedRevision: statement.revision, ...(isOwner ? {} : { ownerPin: pin }) });
      if (result.status === 'saved') {
        setNotice(`Límite de crédito: ${formatCents(creditLimitCents)}.`);
        setEditing({ kind: 'none' });
        setPin('');
        await reload();
      } else if (result.status === 'invalid') {
        setMessage(result.message);
      } else if (result.status === 'stale') {
        setMessage('Alguien cambió este cliente. Vuelve a abrir su cuenta.');
      } else if (result.status === 'not_found') {
        setMessage('Ese cliente ya no existe.');
      } else {
        setMessage(describeOwnerRefusal(result));
      }
    });

  const print = (): void =>
    run(async () => {
      setNotice(describeStatementPrint(await api.printStatement(customerId)));
    });

  return (
    <section aria-label={`Cuenta de ${statement.name}`}>
      <dl className="customer-detail" aria-label="Crédito del cliente">
        <dt>Cliente</dt>
        <dd>{statement.name}</dd>
        <dt>Límite de crédito</dt>
        <dd>{formatCents(statement.creditLimitCents)}</dd>
        <dt>Saldo</dt>
        <dd>
          <strong>{formatCents(statement.balanceCents)}</strong>
        </dd>
        <dt>Disponible</dt>
        <dd>{formatCents(statement.availableCents)}</dd>
      </dl>
      <AgingList buckets={statement.buckets} />
      <h3>Movimientos</h3>
      {statement.lines.length === 0 ? (
        <p className="empty">Sin compras a crédito ni abonos.</p>
      ) : (
        <table className="customer-history" aria-label="Estado de cuenta">
          <thead>
            <tr>
              <th>Fecha</th>
              <th>Qué</th>
              <th>Importe</th>
              <th>Saldo</th>
            </tr>
          </thead>
          <tbody>
            {statement.lines.map((line) => (
              <tr key={line.id}>
                <td>{new Date(line.occurredAt).toLocaleDateString('es-MX')}</td>
                <td>
                  {ENTRY_WORDS[line.kind]}
                  {line.method === null ? '' : ` · ${COLLECTED_METHOD_WORDS[line.method]}`}
                </td>
                <td>{line.kind === 'charge' ? formatCents(line.amountCents) : `-${formatCents(line.amountCents)}`}</td>
                <td>{formatCents(line.balanceCents)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {editing.kind === 'payment' && (
        <section className="quote-cancel" aria-label="Registrar abono">
          <Field label="Importe del abono" numeric="decimal" value={amountText} onChange={setAmountText} autoFocus maxLength={12} />
          <SelectField label="Forma de pago" value={method} onChange={setMethod} options={METHOD_OPTIONS} />
          {method !== 'cash' && (
            <Field
              label={method === 'transfer' ? 'Referencia de la transferencia' : 'Folio de la terminal'}
              value={reference}
              onChange={setReference}
              maxLength={60}
              onEnter={pay}
            />
          )}
          <div className="order-actions">
            <button type="button" className="button" onClick={() => setEditing({ kind: 'none' })}>
              No abonar
            </button>
            <button type="button" className="button button-primary" disabled={isBusy} onClick={pay}>
              Registrar abono
            </button>
          </div>
        </section>
      )}
      {editing.kind === 'limit' && (
        <section className="quote-cancel" aria-label="Cambiar límite de crédito">
          <Field label="Nuevo límite" numeric="decimal" value={limitText} onChange={setLimitText} autoFocus maxLength={12} />
          {!isOwner && <Field label="PIN del dueño" type="password" numeric="integer" value={pin} onChange={setPin} maxLength={8} onEnter={saveLimit} />}
          <div className="order-actions">
            <button type="button" className="button" onClick={() => setEditing({ kind: 'none' })}>
              No cambiar
            </button>
            <button type="button" className="button button-primary" disabled={isBusy} onClick={saveLimit}>
              Guardar límite
            </button>
          </div>
        </section>
      )}
      {notice !== null && (
        <p className="notice notice-info" role="status">
          {notice}
        </p>
      )}
      <Message text={message} />
      <div className="order-actions">
        <button type="button" className="button" onClick={onBack}>
          Volver
        </button>
        <button type="button" className="button" disabled={isBusy} onClick={print}>
          Imprimir estado de cuenta
        </button>
        <button
          type="button"
          className="button"
          onClick={() => {
            setLimitText(formatCents(statement.creditLimitCents).replace(/[$,]/gu, ''));
            setEditing({ kind: 'limit' });
          }}
        >
          Cambiar límite
        </button>
        <button type="button" className="button button-primary" disabled={statement.balanceCents === 0} onClick={() => setEditing({ kind: 'payment' })}>
          Abonar
        </button>
      </div>
    </section>
  );
}
