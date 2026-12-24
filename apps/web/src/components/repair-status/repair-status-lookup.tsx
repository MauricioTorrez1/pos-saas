'use client';

import { useState, type FormEvent } from 'react';
import {
  repairProblemMessage,
  statusHint,
  statusLabel,
  type RepairStatus,
} from '@/lib/repair-status/repair-status';
import type { PortalResult, SolvedChallenge } from '@/lib/self-invoice/portal-api';
import { solveChallenge, type Challenge } from '@/lib/self-invoice/proof-of-work';

/** The server actions the page calls; the page passes the real ones and tests pass fakes. */
export interface RepairStatusActions {
  requestChallenge: () => Promise<PortalResult<Challenge>>;
  findStatus: (folio: string, phone: string, trap: string, solved: SolvedChallenge) => Promise<PortalResult<RepairStatus>>;
}

interface Props {
  actions: RepairStatusActions;
  /** The folio a link carried, if the customer came from one. */
  initialFolio?: string;
  /** Solves the bot challenge; tests pass a quick one. */
  solve?: (challenge: Challenge) => Promise<string>;
}

const DATE_TIME = new Intl.DateTimeFormat('es-MX', { dateStyle: 'long', timeStyle: 'short', timeZone: 'America/Mexico_City' });
const DATE = new Intl.DateTimeFormat('es-MX', { dateStyle: 'long', timeZone: 'UTC' });

function when(instant: string): string {
  return DATE_TIME.format(new Date(instant));
}

/**
 * The public status page of a repair (F2-24, ADR 0137). The customer types the folio of their receipt and their phone;
 * after a bot challenge solved in the browser, the page shows the state of the order and the date of each step. It never
 * shows a name, a phone or an amount.
 */
export function RepairStatusLookup({ actions, initialFolio = '', solve = solveChallenge }: Props) {
  const [folio, setFolio] = useState(initialFolio);
  const [phone, setPhone] = useState('');
  const [trap, setTrap] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [repair, setRepair] = useState<RepairStatus | null>(null);

  async function onFind(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setMessage(null);
    setRepair(null);
    try {
      setBusy('Verificando que no eres un robot…');
      const challenge = await actions.requestChallenge();
      if (!challenge.ok) {
        setMessage(repairProblemMessage(challenge.problem.code));
        return;
      }
      const solved = { challenge: challenge.value.challenge, solution: await solve(challenge.value) };
      setBusy('Buscando tu reparación…');
      const found = await actions.findStatus(folio, phone, trap, solved);
      if (!found.ok) {
        setMessage(repairProblemMessage(found.problem.code));
        return;
      }
      setRepair(found.value);
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="stack">
      <form className="form" onSubmit={onFind} aria-label="Consultar reparación">
        <div className="form__row">
          <div className="field">
            <label htmlFor="repair-folio">Folio de la reparación</label>
            <input
              id="repair-folio"
              name="folio"
              value={folio}
              autoComplete="off"
              autoCapitalize="characters"
              placeholder="TLAP-RC1-00001"
              onChange={(event) => setFolio(event.target.value)}
            />
            <span className="field__hint">Está en grande en el comprobante que te dieron al dejar tu equipo.</span>
          </div>
          <div className="field">
            <label htmlFor="repair-phone">Tu teléfono</label>
            <input
              id="repair-phone"
              name="phone"
              type="tel"
              value={phone}
              inputMode="tel"
              autoComplete="tel"
              placeholder="55 1234 5678"
              onChange={(event) => setPhone(event.target.value)}
            />
            <span className="field__hint">El mismo que dejaste en la tienda.</span>
          </div>
        </div>
        <div className="visually-hidden" aria-hidden="true">
          <label htmlFor="repair-website">No llenes este campo</label>
          <input id="repair-website" tabIndex={-1} autoComplete="off" value={trap} onChange={(event) => setTrap(event.target.value)} />
        </div>
        <div className="form__actions">
          <button type="submit" className="button" disabled={busy !== null}>
            Consultar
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

      {repair && (
        <section className="panel" aria-label="Estado de tu reparación">
          <p>
            Folio <span className="mono">{repair.folio}</span>
          </p>
          <h2>{statusLabel(repair.status)}</h2>
          <p>{statusHint(repair.status)}</p>
          <p className="field__hint">Desde el {when(repair.updatedAt)}.</p>
          {repair.warrantyUntil && <p>Garantía hasta el {DATE.format(new Date(`${repair.warrantyUntil}T00:00:00Z`))}.</p>}
          <ol className="stack" aria-label="Historial">
            <li>Recibido · {when(repair.receivedAt)}</li>
            {repair.history.map((step) => (
              <li key={`${step.status}-${step.changedAt}`}>
                {statusLabel(step.status)} · {when(step.changedAt)}
              </li>
            ))}
          </ol>
        </section>
      )}
    </div>
  );
}
