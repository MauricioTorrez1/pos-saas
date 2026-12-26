import type { Metadata } from 'next';
import Link from 'next/link';
import {
  evidenceItems,
  failureOf,
  failureText,
  formatCents,
  formatMoment,
  itemAnchor,
  itemHref,
  kindLabel,
  ruleLabel,
  statusLabel,
} from '@/lib/alerts/alerts';
import { getAlertsApi } from '@/lib/server';
import { reviewAction } from '../actions';

export const metadata: Metadata = { title: 'Alerta' };
export const dynamic = 'force-dynamic';

interface AlertPageProps {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ reviewed?: string; failed?: string }>;
}

/**
 * One alert: why it fired, the sales, returns, cuts or price changes involved, and the owner's review (F4-09).
 */
export default async function AlertPage({ params, searchParams }: AlertPageProps) {
  const { id } = await params;
  const query = await searchParams;
  const result = await (await getAlertsApi()).get(id);
  if (!result.ok) {
    return (
      <>
        <h1>Alerta</h1>
        <p className="notice notice--danger" role="alert">
          {failureText(failureOf(result.status))}
        </p>
        <Link href="/alerts">Volver a las alertas</Link>
      </>
    );
  }
  const alert = result.data;
  const items = evidenceItems(alert);

  return (
    <>
      <div className="shell__heading">
        <p className="panel__label">
          {ruleLabel(alert.rule)} · {statusLabel(alert.status)}
        </p>
        <h1>{alert.summary}</h1>
        <p>{alert.explanation}</p>
        <p className="panel__detail">
          Encontrada el {formatMoment(alert.detectedAt)}
          {alert.emailed ? ' · enviada a tu correo' : ''}
        </p>
      </div>

      {query.reviewed && (
        <p className="notice notice--ok" role="status">
          {query.reviewed === 'dismiss' ? 'Alerta descartada.' : 'Alerta marcada como revisada.'}
        </p>
      )}
      {query.failed && (
        <p className="notice notice--danger" role="alert">
          {failureText(query.failed)}
        </p>
      )}

      <section className="panel stack" aria-labelledby="records-title">
        <h2 id="records-title" className="panel__label">
          Qué la disparó
        </h2>
        <ul className="stack">
          {items.map((item) => (
            <li key={item.id} id={itemAnchor(item)} data-testid="alert-item">
              <strong>{kindLabel(item.kind)}</strong> · {formatMoment(item.at)}
              {item.amountCents !== null ? ` · ${formatCents(item.amountCents)}` : ''}
              <br />
              <Link href={itemHref(alert.id, item)}>{item.label}</Link>
            </li>
          ))}
        </ul>
      </section>

      {alert.status === 'open' ? (
        <form action={reviewAction} className="panel stack">
          <input type="hidden" name="id" value={alert.id} />
          <label className="field">
            <span>Nota (opcional)</span>
            <textarea name="note" maxLength={500} rows={3} />
          </label>
          <p>
            <button type="submit" name="decision" value="acknowledge" className="button">
              Marcar como revisada
            </button>{' '}
            <button type="submit" name="decision" value="dismiss" className="button button--quiet">
              Descartar
            </button>
          </p>
        </form>
      ) : (
        <p className="panel" data-testid="alert-resolution">
          {alert.status === 'dismissed' ? 'Descartada' : 'Revisada'}
          {alert.resolvedAt ? ` el ${formatMoment(alert.resolvedAt)}` : ''}
          {alert.resolutionNote ? `: ${alert.resolutionNote}` : '.'}
        </p>
      )}

      <p>
        <Link href="/alerts">Volver a las alertas</Link>
      </p>
    </>
  );
}
