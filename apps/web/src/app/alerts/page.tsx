import type { Metadata } from 'next';
import Link from 'next/link';
import { ALERT_STATUSES, failureOf, failureText, formatMoment, parseStatusFilter, ruleLabel, statusLabel } from '@/lib/alerts/alerts';
import { getAlertsApi } from '@/lib/server';
import { evaluateAction } from './actions';

export const metadata: Metadata = { title: 'Alertas' };
export const dynamic = 'force-dynamic';

interface AlertsPageProps {
  searchParams: Promise<{ status?: string | string[]; checked?: string; failed?: string }>;
}

function checkedNotice(checked: string | undefined): string | null {
  if (checked === undefined) {
    return null;
  }
  const created = Number(checked);
  if (created === 0) {
    return 'Revisamos todo de nuevo y no hay alertas nuevas.';
  }
  return created === 1 ? 'Revisamos todo de nuevo: hay 1 alerta nueva.' : `Revisamos todo de nuevo: hay ${created} alertas nuevas.`;
}

/**
 * The fraud alerts of the business (F4-09, ADR 0146): what each rule found, newest first, filtered by status. Each row
 * says in plain words why it fired and opens the records involved.
 */
export default async function AlertsPage({ searchParams }: AlertsPageProps) {
  const params = await searchParams;
  const filter = parseStatusFilter(params.status);
  const result = await (await getAlertsApi()).list(filter);
  const notice = checkedNotice(params.checked);

  return (
    <>
      <div className="shell__heading shell__heading--split">
        <div>
          <h1>Alertas</h1>
          <p>
            Señales de posible fraude que el sistema encontró comparando a cada persona con lo normal en tu negocio. Una alerta
            no prueba nada: es algo que conviene mirar con calma.
          </p>
        </div>
        <form action={evaluateAction}>
          <button type="submit" className="button">
            Revisar ahora
          </button>
        </form>
      </div>

      {notice && (
        <p className="notice notice--ok" role="status">
          {notice}
        </p>
      )}
      {params.failed && (
        <p className="notice notice--danger" role="alert">
          {failureText(params.failed)}
        </p>
      )}

      <nav className="shell__nav" aria-label="Filtrar por estado">
        <Link href="/alerts" aria-current={filter === null ? 'page' : undefined}>
          Todas
        </Link>
        {ALERT_STATUSES.map(({ status, label }) => (
          <Link key={status} href={`/alerts?status=${status}`} aria-current={filter === status ? 'page' : undefined}>
            {label}
          </Link>
        ))}
      </nav>

      {!result.ok ? (
        <p className="notice notice--danger" role="alert">
          {failureText(failureOf(result.status))}
        </p>
      ) : result.data.length === 0 ? (
        <div className="panel stack">
          <p className="panel__value">{filter ? 'No hay alertas en este estado' : 'Sin alertas por ahora'}</p>
          <p className="panel__detail">
            Las reglas revisan lo que suben las cajas: devoluciones, cortes, cambios de precio y la hora de cada venta.
          </p>
        </div>
      ) : (
        <ul className="stack" aria-label="Alertas">
          {result.data.map((alert) => (
            <li key={alert.id} className="panel stack" data-testid="alert-row">
              <p className="panel__label">
                {ruleLabel(alert.rule)} · {statusLabel(alert.status)} · {formatMoment(alert.detectedAt)}
              </p>
              <p className="panel__value">
                <Link href={`/alerts/${alert.id}`}>{alert.summary}</Link>
              </p>
              <p className="panel__detail">{alert.explanation}</p>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
