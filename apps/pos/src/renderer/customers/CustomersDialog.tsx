import { formatCents } from '@pos-saas/money';
import { useEffect, useState, type ReactElement } from 'react';

import type { AccountsApi } from '../../shared/accounts';
import type { UserSummary } from '../../shared/auth';
import {
  CFDI_USES,
  PRIVACY_NOTICE_TEXT,
  TAX_REGIMES,
  describeCustomerError,
  type Customer,
  type CustomerFieldError,
  type CustomerHistoryEntry,
  type CustomerSummary,
  type CustomersApi,
  type SaveCustomerRequest,
} from '../../shared/customers';
import { CheckField, Field, Message, useAction } from '../ui/form-parts';
import { Modal } from '../ui/Modal';
import { AccountPanel } from './AccountPanel';
import type { ClubApi } from '../../shared/club';
import { ClubPanel } from '../club/ClubPanel';

interface CustomersDialogProps {
  readonly api: CustomersApi;
  readonly user: UserSummary;
  /** When given, the dialog picks a customer for the sale: choosing one calls it and closes. */
  readonly onPick?: (customer: CustomerSummary) => void;
  readonly onClose: () => void;
  /** The customer accounts (F2-09); when given, each customer offers its credit and payments. */
  readonly accountsApi?: AccountsApi;
  /** The tradesmen club (F2-06); when given, each customer offers his membership and points. */
  readonly clubApi?: ClubApi;
}

type View =
  | { readonly kind: 'list' }
  | { readonly kind: 'form'; readonly customer: Customer | null }
  | { readonly kind: 'detail'; readonly customer: Customer; readonly history: readonly CustomerHistoryEntry[] }
  | { readonly kind: 'account'; readonly customerId: string }
  | { readonly kind: 'club'; readonly customerId: string; readonly name: string };

interface FormValues {
  name: string;
  phone: string;
  email: string;
  notes: string;
  isActive: boolean;
  withFiscal: boolean;
  rfc: string;
  legalName: string;
  taxRegime: string;
  postalCode: string;
  cfdiUse: string;
  privacyAccepted: boolean;
  ownerPin: string;
}

function formFor(customer: Customer | null): FormValues {
  return {
    name: customer?.name ?? '',
    phone: customer?.phone ?? '',
    email: customer?.email ?? '',
    notes: customer?.notes ?? '',
    isActive: customer?.isActive ?? true,
    withFiscal: customer?.fiscal != null,
    rfc: customer?.fiscal?.rfc ?? '',
    legalName: customer?.fiscal?.legalName ?? '',
    taxRegime: customer?.fiscal?.taxRegime ?? '612',
    postalCode: customer?.fiscal?.postalCode ?? '',
    cfdiUse: customer?.fiscal?.cfdiUse ?? 'G03',
    privacyAccepted: false,
    ownerPin: '',
  };
}

const KIND_WORDS: Readonly<Record<CustomerHistoryEntry['kind'], string>> = { sale: 'Compra', return: 'Devolución', quote: 'Cotización' };

function describeRefusal(status: string, attemptsLeft?: number): string {
  if (status === 'authorization_required') return 'Hace falta el PIN del dueño.';
  if (status === 'wrong_pin') return `PIN incorrecto. Quedan ${String(attemptsLeft ?? 0)} intentos.`;
  if (status === 'locked') return 'Demasiados intentos con el PIN. Espera unos minutos.';
  return 'No se pudo hacer.';
}

/**
 * The customers of the store at the register (F2-04, F2-05): search by name or phone, add one after the customer accepts
 * the privacy notice, and, with the owner or the PIN of an owner, see its personal data and history, change it or erase it.
 *
 * @param props.api the bridge of the customers
 * @param props.user who is signed in
 * @param props.onPick when given, choosing a customer attaches it to the sale
 * @param props.onClose closes the dialog
 * @param props.accountsApi the customer accounts, to see the credit and take payments
 * @param props.clubApi the club, to enroll a customer and see his points
 * @returns the dialog
 */
export function CustomersDialog({ api, user, onPick, onClose, accountsApi, clubApi }: CustomersDialogProps): ReactElement {
  const [view, setView] = useState<View>({ kind: 'list' });
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<readonly CustomerSummary[]>([]);
  const [pin, setPin] = useState('');
  const [opening, setOpening] = useState<CustomerSummary | null>(null);
  const { isBusy, message, setMessage, run } = useAction();
  const isOwner = user.role === 'owner';

  useEffect(() => {
    if (view.kind !== 'list') {
      return undefined;
    }
    let isCurrent = true;
    api
      .search(query, onPick === undefined)
      .then((found) => isCurrent && setResults(found))
      .catch(() => isCurrent && setResults([]));
    return () => {
      isCurrent = false;
    };
  }, [api, query, view, onPick]);

  const openDetail = (customer: CustomerSummary, ownerPin?: string): void =>
    run(async () => {
      const result = await api.read({ customerId: customer.id, ...(ownerPin === undefined ? {} : { ownerPin }) });
      if (result.status === 'found') {
        setOpening(null);
        setPin('');
        setView({ kind: 'detail', customer: result.customer, history: result.history });
      } else if (result.status === 'not_found') {
        setMessage('Ese cliente ya no existe.');
      } else {
        setOpening(customer);
        setMessage(result.status === 'authorization_required' && ownerPin === undefined ? null : describeRefusal(result.status, 'attemptsLeft' in result ? result.attemptsLeft : undefined));
      }
    });

  const title = onPick === undefined ? 'Clientes' : 'Cliente de la venta';

  return (
    <Modal title={title} className="customers" onClose={view.kind === 'list' ? onClose : () => setView({ kind: 'list' })}>
      {view.kind === 'list' && (
        <section aria-label="Lista de clientes">
          <Field label="Buscar por nombre o teléfono" value={query} onChange={setQuery} autoFocus maxLength={120} />
          {results.length === 0 ? (
            <p className="empty">{query.trim() === '' ? 'Todavía no hay clientes.' : 'Ningún cliente coincide.'}</p>
          ) : (
            <ul className="customer-results" aria-label="Clientes encontrados">
              {results.map((customer) => (
                <li key={customer.id}>
                  <span className="customer-name">{customer.name}</span>
                  {customer.phone !== null && <span className="customer-phone"> · {customer.phone}</span>}
                  {customer.hasFiscal && <span className="customer-badge"> · Factura</span>}
                  {!customer.isActive && <span className="customer-badge"> · Inactivo</span>}
                  <span className="order-actions">
                    {onPick !== undefined && (
                      <button type="button" className="button button-primary" onClick={() => onPick(customer)}>
                        Elegir {customer.name}
                      </button>
                    )}
                    <button type="button" className="button" disabled={isBusy} onClick={() => openDetail(customer)}>
                      Ver {customer.name}
                    </button>
                    {accountsApi !== undefined && (
                      <button type="button" className="button" onClick={() => setView({ kind: 'account', customerId: customer.id })}>
                        Cuenta de {customer.name}
                      </button>
                    )}
                    {clubApi !== undefined && (
                      <button type="button" className="button" onClick={() => setView({ kind: 'club', customerId: customer.id, name: customer.name })}>
                        Club de {customer.name}
                      </button>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {opening !== null && (
            <section className="quote-cancel" aria-label="Autorizar ver cliente">
              <p>Los datos personales de {opening.name} los ve el dueño.</p>
              <Field label="PIN del dueño" type="password" numeric="integer" value={pin} onChange={setPin} autoFocus maxLength={8} onEnter={() => openDetail(opening, pin)} />
              <div className="order-actions">
                <button type="button" className="button" onClick={() => setOpening(null)}>
                  No ver
                </button>
                <button type="button" className="button button-primary" disabled={isBusy} onClick={() => openDetail(opening, pin)}>
                  Ver datos
                </button>
              </div>
            </section>
          )}
          <Message text={message} />
          <div className="order-actions">
            <button type="button" className="button" onClick={onClose}>
              Cerrar <kbd>Esc</kbd>
            </button>
            <button type="button" className="button button-primary" onClick={() => setView({ kind: 'form', customer: null })}>
              Nuevo cliente
            </button>
          </div>
        </section>
      )}
      {view.kind === 'form' && (
        <CustomerForm
          api={api}
          customer={view.customer}
          needsPin={!isOwner && view.customer !== null}
          onSaved={(customer) => {
            if (onPick !== undefined && view.customer === null) {
              onPick({ id: customer.id, name: customer.name, phone: customer.phone, isActive: customer.isActive, hasFiscal: customer.fiscal !== null });
              return;
            }
            setView(view.customer === null ? { kind: 'list' } : { kind: 'detail', customer, history: [] });
            setQuery(customer.name);
          }}
          onCancel={() => setView({ kind: 'list' })}
        />
      )}
      {view.kind === 'club' && clubApi !== undefined && (
        <ClubPanel api={clubApi} customerId={view.customerId} customerName={view.name} isOwner={isOwner} onBack={() => setView({ kind: 'list' })} />
      )}
      {view.kind === 'account' && accountsApi !== undefined && (
        <AccountPanel api={accountsApi} customerId={view.customerId} isOwner={isOwner} onBack={() => setView({ kind: 'list' })} />
      )}
      {view.kind === 'detail' && (
        <CustomerDetail
          api={api}
          customer={view.customer}
          history={view.history}
          needsPin={!isOwner}
          onEdit={() => setView({ kind: 'form', customer: view.customer })}
          onErased={() => setView({ kind: 'list' })}
          onBack={() => setView({ kind: 'list' })}
        />
      )}
    </Modal>
  );
}

interface CustomerFormProps {
  readonly api: CustomersApi;
  readonly customer: Customer | null;
  readonly needsPin: boolean;
  readonly onSaved: (customer: Customer) => void;
  readonly onCancel: () => void;
}

function CustomerForm({ api, customer, needsPin, onSaved, onCancel }: CustomerFormProps): ReactElement {
  const [values, setValues] = useState<FormValues>(() => formFor(customer));
  const [problems, setProblems] = useState<readonly CustomerFieldError[]>([]);
  const { isBusy, message, setMessage, run } = useAction();
  const set = <Key extends keyof FormValues>(key: Key) => (value: FormValues[Key]) => setValues((current) => ({ ...current, [key]: value }));
  const problemOf = (field: string): string | undefined => {
    const found = problems.find((problem) => problem.field === field);
    return found === undefined ? undefined : describeCustomerError(found);
  };

  const save = (): void =>
    run(async () => {
      const request: SaveCustomerRequest = {
        name: values.name,
        phone: values.phone,
        email: values.email,
        notes: values.notes,
        isActive: values.isActive,
        fiscal: values.withFiscal
          ? { rfc: values.rfc, legalName: values.legalName, taxRegime: values.taxRegime, postalCode: values.postalCode, cfdiUse: values.cfdiUse }
          : null,
        ...(customer === null ? { privacyAccepted: values.privacyAccepted } : { customerId: customer.id, expectedRevision: customer.revision }),
        ...(needsPin ? { ownerPin: values.ownerPin } : {}),
      };
      const result = await api.save(request);
      setProblems([]);
      if (result.status === 'saved' || result.status === 'unchanged') {
        onSaved(result.customer);
      } else if (result.status === 'invalid') {
        setProblems(result.errors);
        setMessage(result.errors.map(describeCustomerError).join(' '));
      } else if (result.status === 'privacy_required') {
        setMessage('El cliente tiene que aceptar el aviso de privacidad para guardar sus datos.');
      } else if (result.status === 'stale') {
        setMessage('Alguien cambió este cliente mientras lo editabas. Vuelve a abrirlo.');
      } else if (result.status === 'erased' || result.status === 'not_found') {
        setMessage('Este cliente ya no se puede cambiar.');
      } else {
        setMessage(describeRefusal(result.status, 'attemptsLeft' in result ? result.attemptsLeft : undefined));
      }
    });

  return (
    <section aria-label={customer === null ? 'Nuevo cliente' : 'Editar cliente'}>
      <Field label="Nombre" value={values.name} onChange={set('name')} autoFocus maxLength={120} problem={problemOf('name')} />
      <Field label="Teléfono" value={values.phone} onChange={set('phone')} maxLength={20} problem={problemOf('phone')} hint="10 dígitos" />
      <Field label="Correo (opcional)" value={values.email} onChange={set('email')} maxLength={254} problem={problemOf('email')} />
      <Field label="Notas (opcional)" value={values.notes} onChange={set('notes')} maxLength={500} problem={problemOf('notes')} />
      <CheckField label="Pide factura: capturar datos fiscales" checked={values.withFiscal} onChange={set('withFiscal')} />
      {values.withFiscal && (
        <fieldset className="customer-fiscal">
          <legend>Datos fiscales (como vienen en la constancia)</legend>
          <Field label="RFC" value={values.rfc} onChange={set('rfc')} maxLength={13} problem={problemOf('fiscal.rfc')} />
          <Field label="Razón social" value={values.legalName} onChange={set('legalName')} maxLength={254} problem={problemOf('fiscal.legalName')} />
          <label className="payment-field">
            <span>Régimen fiscal</span>
            <select value={values.taxRegime} onChange={(event) => set('taxRegime')(event.target.value)}>
              {TAX_REGIMES.map(({ code, label }) => (
                <option key={code} value={code}>
                  {code} · {label}
                </option>
              ))}
            </select>
          </label>
          <Field label="Código postal fiscal" value={values.postalCode} onChange={set('postalCode')} numeric="integer" maxLength={5} problem={problemOf('fiscal.postalCode')} />
          <label className="payment-field">
            <span>Uso del CFDI</span>
            <select value={values.cfdiUse} onChange={(event) => set('cfdiUse')(event.target.value)}>
              {CFDI_USES.map(({ code, label }) => (
                <option key={code} value={code}>
                  {code} · {label}
                </option>
              ))}
            </select>
          </label>
        </fieldset>
      )}
      {customer !== null && <CheckField label="Cliente activo" checked={values.isActive} onChange={set('isActive')} />}
      {customer === null && (
        <section className="privacy-notice" aria-label="Aviso de privacidad">
          <p>{PRIVACY_NOTICE_TEXT}</p>
          <CheckField label="El cliente aceptó el aviso de privacidad" checked={values.privacyAccepted} onChange={set('privacyAccepted')} />
        </section>
      )}
      {needsPin && <Field label="PIN del dueño" type="password" numeric="integer" value={values.ownerPin} onChange={set('ownerPin')} maxLength={8} onEnter={save} />}
      <Message text={message} />
      <div className="order-actions">
        <button type="button" className="button" onClick={onCancel}>
          Volver
        </button>
        <button type="button" className="button button-primary" disabled={isBusy} onClick={save}>
          Guardar cliente
        </button>
      </div>
    </section>
  );
}

interface CustomerDetailProps {
  readonly api: CustomersApi;
  readonly customer: Customer;
  readonly history: readonly CustomerHistoryEntry[];
  readonly needsPin: boolean;
  readonly onEdit: () => void;
  readonly onErased: () => void;
  readonly onBack: () => void;
}

function CustomerDetail({ api, customer, history, needsPin, onEdit, onErased, onBack }: CustomerDetailProps): ReactElement {
  const [erasing, setErasing] = useState<{ pin: string } | null>(null);
  const { isBusy, message, setMessage, run } = useAction();

  const erase = (): void =>
    run(async () => {
      const result = await api.erase({ customerId: customer.id, expectedRevision: customer.revision, ...(needsPin ? { ownerPin: erasing?.pin ?? '' } : {}) });
      if (result.status === 'erased' || result.status === 'already_erased') {
        onErased();
      } else if (result.status === 'stale') {
        setMessage('Alguien cambió este cliente. Vuelve a abrirlo.');
      } else if (result.status === 'not_found') {
        setMessage('Ese cliente ya no existe.');
      } else {
        setMessage(describeRefusal(result.status, 'attemptsLeft' in result ? result.attemptsLeft : undefined));
      }
    });

  return (
    <section aria-label={`Cliente ${customer.name}`}>
      <dl className="customer-detail">
        <dt>Nombre</dt>
        <dd>{customer.name}</dd>
        <dt>Teléfono</dt>
        <dd>{customer.phone ?? '—'}</dd>
        <dt>Correo</dt>
        <dd>{customer.email ?? '—'}</dd>
        <dt>Datos fiscales</dt>
        <dd>{customer.fiscal === null ? 'Sin datos fiscales' : `${customer.fiscal.rfc} · ${customer.fiscal.legalName} · régimen ${customer.fiscal.taxRegime} · CP ${customer.fiscal.postalCode} · ${customer.fiscal.cfdiUse}`}</dd>
        <dt>Notas</dt>
        <dd>{customer.notes ?? '—'}</dd>
        <dt>Aviso de privacidad</dt>
        <dd>
          Versión {customer.privacyNoticeVersion}, aceptado el {new Date(customer.privacyAcceptedAt).toLocaleDateString('es-MX')}
        </dd>
      </dl>
      <h3>Historial en esta caja</h3>
      {history.length === 0 ? (
        <p className="empty">Sin compras, devoluciones ni cotizaciones todavía.</p>
      ) : (
        <table className="customer-history" aria-label="Historial del cliente">
          <thead>
            <tr>
              <th>Qué</th>
              <th>Folio</th>
              <th>Fecha</th>
              <th>Importe</th>
            </tr>
          </thead>
          <tbody>
            {history.map((entry) => (
              <tr key={`${entry.kind}-${entry.id}`}>
                <td>{KIND_WORDS[entry.kind]}</td>
                <td>{entry.folio}</td>
                <td>{new Date(entry.at).toLocaleString('es-MX')}</td>
                <td>{formatCents(entry.totalCents)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {erasing !== null && (
        <section className="quote-cancel" aria-label="Borrar datos del cliente">
          <p>Se borran el teléfono, el correo, los datos fiscales y las notas. Sus compras se quedan sin nombre. No se puede deshacer.</p>
          {needsPin && <Field label="PIN del dueño" type="password" numeric="integer" value={erasing.pin} onChange={(pin) => setErasing({ pin })} autoFocus maxLength={8} onEnter={erase} />}
          <div className="order-actions">
            <button type="button" className="button" onClick={() => setErasing(null)}>
              No borrar
            </button>
            <button type="button" className="button button-danger" disabled={isBusy} onClick={erase}>
              Sí, borrar sus datos
            </button>
          </div>
        </section>
      )}
      <Message text={message} />
      <div className="order-actions">
        <button type="button" className="button" onClick={onBack}>
          Volver a la lista
        </button>
        {!customer.erased && (
          <>
            <button type="button" className="button" onClick={onEdit}>
              Editar
            </button>
            <button type="button" className="button button-danger" onClick={() => setErasing({ pin: '' })}>
              Borrar datos
            </button>
          </>
        )}
      </div>
    </section>
  );
}
