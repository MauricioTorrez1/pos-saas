'use client';

import { useState, type FormEvent } from 'react';
import { formatCents } from '@/lib/invoicing/messages';
import { CFDI_USES, TAX_REGIMES, normalizeReceiver, validateReceiver, type ReceiverField, type ReceiverInput } from '@/lib/self-invoice/fiscal';
import { fieldMessages, problemMessage, ticketStateMessage } from '@/lib/self-invoice/messages';
import type { PortalInvoice, PortalResult, PortalTicket, SolvedChallenge } from '@/lib/self-invoice/portal-api';
import { solveChallenge, type Challenge } from '@/lib/self-invoice/proof-of-work';

/** The server actions the portal calls; the page passes the real ones and tests pass fakes. */
export interface PortalActions {
  requestChallenge: () => Promise<PortalResult<Challenge>>;
  findTicket: (code: string, total: string, solved: SolvedChallenge) => Promise<PortalResult<PortalTicket>>;
  invoiceTicket: (
    code: string,
    total: string,
    receiver: ReceiverInput,
    privacyNoticeAccepted: boolean,
    trap: string,
    solved: SolvedChallenge,
  ) => Promise<PortalResult<PortalInvoice>>;
}

interface Props {
  actions: PortalActions;
  /** The code the QR of the ticket carries, if the buyer came from it. */
  initialCode?: string;
  /** Solves the bot challenge; tests pass a quick one. */
  solve?: (challenge: Challenge) => Promise<string>;
}

const EMPTY_RECEIVER: ReceiverInput = { legalName: '', taxId: '', taxRegime: '', cfdiUse: 'G03', zipCode: '', email: '' };

const DATE_FORMAT = new Intl.DateTimeFormat('es-MX', { dateStyle: 'long', timeZone: 'UTC' });

function longDate(day: string): string {
  return DATE_FORMAT.format(new Date(`${day}T00:00:00Z`));
}

/**
 * The public self-invoicing portal (F2-01, RF-057, ADR 0087). Step 1: the buyer types the code and the total of the
 * ticket. Step 2: if the ticket can be invoiced, the fiscal data and the acceptance of the privacy notice. Step 3: the
 * invoice, to download as PDF and XML. Each request first solves a bot challenge in the browser.
 */
export function SelfInvoicePortal({ actions, initialCode = '', solve = solveChallenge }: Props) {
  const [code, setCode] = useState(initialCode);
  const [total, setTotal] = useState('');
  const [ticket, setTicket] = useState<PortalTicket | null>(null);
  const [receiver, setReceiver] = useState<ReceiverInput>(EMPTY_RECEIVER);
  const [accepted, setAccepted] = useState(false);
  const [trap, setTrap] = useState('');
  const [errors, setErrors] = useState<Partial<Record<ReceiverField, string>>>({});
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [invoice, setInvoice] = useState<PortalInvoice | null>(null);

  async function solved(): Promise<SolvedChallenge | null> {
    setBusy('Verificando que no eres un robot…');
    const challenge = await actions.requestChallenge();
    if (!challenge.ok) {
      setMessage(problemMessage(challenge.problem));
      return null;
    }
    return { challenge: challenge.value.challenge, solution: await solve(challenge.value) };
  }

  async function onFind(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setMessage(null);
    setTicket(null);
    try {
      const proof = await solved();
      if (proof === null) {
        return;
      }
      setBusy('Buscando tu ticket…');
      const found = await actions.findTicket(code, total, proof);
      if (!found.ok) {
        setMessage(problemMessage(found.problem));
        return;
      }
      setTicket(found.value);
      setMessage(ticketStateMessage(found.value));
    } finally {
      setBusy(null);
    }
  }

  async function onInvoice(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setMessage(null);
    const local = validateReceiver(normalizeReceiver(receiver));
    setErrors(local);
    if (Object.keys(local).length > 0) {
      setMessage('Revisa los datos marcados.');
      return;
    }
    if (!accepted) {
      setMessage('Para facturar, acepta el aviso de privacidad.');
      return;
    }
    try {
      const proof = await solved();
      if (proof === null) {
        return;
      }
      setBusy('Timbrando tu factura con el SAT…');
      const issued = await actions.invoiceTicket(code, total, receiver, accepted, trap, proof);
      if (!issued.ok) {
        setErrors(fieldMessages(issued.problem.fieldErrors));
        const detail = issued.problem.providerMessage ? ` (${issued.problem.providerMessage})` : '';
        setMessage(problemMessage(issued.problem) + detail);
        return;
      }
      setInvoice(issued.value);
    } finally {
      setBusy(null);
    }
  }

  function setField(field: ReceiverField, value: string) {
    setReceiver({ ...receiver, [field]: value });
    setErrors({ ...errors, [field]: undefined });
  }

  if (invoice !== null) {
    const link = (kind: 'pdf' | 'xml') =>
      `/factura/archivo?tipo=${kind}&enlace=${encodeURIComponent(invoice.downloadToken)}`;
    return (
      <section className="stack" aria-label="Factura lista">
        <p className="notice notice--ok" role="status">
          Tu factura del ticket {String(invoice.folio).padStart(6, '0')} por {formatCents(invoice.totalCents)} quedó timbrada.
          {invoice.emailSent ? ' También te la enviamos por correo.' : ''}
        </p>
        <p>
          Folio fiscal (UUID): <span className="mono">{invoice.fiscalUuid}</span>
        </p>
        <div className="form__actions">
          <a className="button" href={link('pdf')}>
            Descargar PDF
          </a>
          <a className="button button--quiet" href={link('xml')}>
            Descargar XML
          </a>
        </div>
        <p className="field__hint">Los enlaces sirven 24 horas. Después, factura de nuevo con el mismo RFC para descargarla otra vez.</p>
      </section>
    );
  }

  const canInvoice = ticket !== null && (ticket.state === 'AVAILABLE' || ticket.state === 'ALREADY_INVOICED');
  const field = (name: ReceiverField, label: string, props: { autoComplete?: string; inputMode?: 'numeric' | 'email'; hint?: string } = {}) => (
    <div className="field">
      <label htmlFor={`receiver-${name}`}>{label}</label>
      <input
        id={`receiver-${name}`}
        name={name}
        value={receiver[name]}
        autoComplete={props.autoComplete}
        inputMode={props.inputMode}
        aria-invalid={errors[name] ? true : undefined}
        aria-describedby={errors[name] ? `receiver-${name}-error` : undefined}
        onChange={(event) => setField(name, event.target.value)}
      />
      {props.hint && <span className="field__hint">{props.hint}</span>}
      {errors[name] && (
        <span className="field__error" id={`receiver-${name}-error`}>
          {errors[name]}
        </span>
      )}
    </div>
  );

  return (
    <div className="stack">
      <form className="form" onSubmit={onFind} aria-label="Buscar ticket">
        <div className="form__row">
          <div className="field">
            <label htmlFor="ticket-code">Código del ticket</label>
            <input
              id="ticket-code"
              name="code"
              value={code}
              autoComplete="off"
              autoCapitalize="characters"
              placeholder="XXXX-XXXX-XXXX"
              onChange={(event) => setCode(event.target.value)}
            />
            <span className="field__hint">Está al final de tu ticket, junto al código QR.</span>
          </div>
          <div className="field">
            <label htmlFor="ticket-total">Total del ticket</label>
            <input
              id="ticket-total"
              name="total"
              value={total}
              inputMode="decimal"
              autoComplete="off"
              placeholder="0.00"
              onChange={(event) => setTotal(event.target.value)}
            />
          </div>
        </div>
        <div className="form__actions">
          <button type="submit" className="button" disabled={busy !== null}>
            Buscar ticket
          </button>
        </div>
      </form>

      {busy && (
        <p className="notice" role="status" aria-live="polite">
          {busy}
        </p>
      )}
      {message && (
        <p className="notice notice--danger" role="alert">
          {message}
        </p>
      )}

      {ticket && (
        <section className="panel" aria-label="Tu ticket">
          <p>
            <strong>{ticket.businessName}</strong> · Ticket {String(ticket.folio).padStart(6, '0')} del {longDate(ticket.day)} por{' '}
            {formatCents(ticket.totalCents)}
          </p>
          {ticket.state === 'AVAILABLE' && <p className="field__hint">Puedes facturarlo hasta el {longDate(ticket.lastDay)}.</p>}
        </section>
      )}

      {canInvoice && (
        <form className="form" onSubmit={onInvoice} aria-label="Datos fiscales" noValidate>
          {field('taxId', 'RFC', { autoComplete: 'off' })}
          {field('legalName', 'Nombre o razón social', {
            autoComplete: 'organization',
            hint: 'Exactamente como en tu constancia de situación fiscal, sin «S.A. de C.V.».',
          })}
          <div className="field">
            <label htmlFor="receiver-taxRegime">Régimen fiscal</label>
            <select
              id="receiver-taxRegime"
              value={receiver.taxRegime}
              aria-invalid={errors.taxRegime ? true : undefined}
              onChange={(event) => setField('taxRegime', event.target.value)}
            >
              <option value="">Elige tu régimen…</option>
              {TAX_REGIMES.map((regime) => (
                <option key={regime.code} value={regime.code}>
                  {regime.label}
                </option>
              ))}
            </select>
            {errors.taxRegime && <span className="field__error">{errors.taxRegime}</span>}
          </div>
          <div className="field">
            <label htmlFor="receiver-cfdiUse">Uso del CFDI</label>
            <select id="receiver-cfdiUse" value={receiver.cfdiUse} onChange={(event) => setField('cfdiUse', event.target.value)}>
              {CFDI_USES.map((use) => (
                <option key={use.code} value={use.code}>
                  {use.label}
                </option>
              ))}
            </select>
            {errors.cfdiUse && <span className="field__error">{errors.cfdiUse}</span>}
          </div>
          {field('zipCode', 'Código postal fiscal', { inputMode: 'numeric', autoComplete: 'postal-code' })}
          {field('email', 'Correo para recibirla (opcional)', { inputMode: 'email', autoComplete: 'email' })}
          <div className="visually-hidden" aria-hidden="true">
            <label htmlFor="receiver-website">No llenes este campo</label>
            <input id="receiver-website" tabIndex={-1} autoComplete="off" value={trap} onChange={(event) => setTrap(event.target.value)} />
          </div>
          <label className="field">
            <span>
              <input type="checkbox" checked={accepted} onChange={(event) => setAccepted(event.target.checked)} /> Leí y acepto el{' '}
              <a href="/factura/aviso-de-privacidad" target="_blank" rel="noopener">
                aviso de privacidad
              </a>
              .
            </span>
          </label>
          <div className="form__actions">
            <button type="submit" className="button" disabled={busy !== null}>
              {ticket?.state === 'ALREADY_INVOICED' ? 'Descargar mi factura' : 'Facturar'}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
