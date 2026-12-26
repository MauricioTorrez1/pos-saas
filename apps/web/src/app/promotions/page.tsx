import type { Metadata } from 'next';
import Link from 'next/link';
import { RegisterVersionBanner } from '@/components/promotions/register-version-banner';
import { RuleRowActions } from '@/components/promotions/rule-row-actions';
import { failureErrors } from '@/lib/promotions/messages';
import { businessToday, parseStatusFilter, RULE_STATUSES, sortRows, toRow, type RuleRow } from '@/lib/promotions/rule-status';
import { getPromotionsApi } from '@/lib/server';
import { archiveRuleAction, setRuleActiveAction } from './actions';

export const metadata: Metadata = { title: 'Promociones' };
export const dynamic = 'force-dynamic';

interface PromotionsPageProps {
  searchParams: Promise<{ status?: string | string[]; saved?: string }>;
}

function toggleOf(row: RuleRow): 'pause' | 'resume' | null {
  if (row.status === 'expired') {
    return null;
  }
  return row.status === 'paused' ? 'resume' : 'pause';
}

/**
 * The promotions of the business (F3-16): what each one does, to what, when and where it stands today, with filters by
 * status. The day is the business day in Mexico City, the same the registers use to decide whether a rule applies.
 */
export default async function PromotionsPage({ searchParams }: PromotionsPageProps) {
  const params = await searchParams;
  const filter = parseStatusFilter(params.status);
  const result = await (await getPromotionsApi()).list();
  const today = businessToday();
  const rows = result.ok ? sortRows(result.data.map((rule) => toRow(rule, today))) : [];
  const shown = filter ? rows.filter((row) => row.status === filter) : rows;
  const countOf = (status: RuleRow['status']) => rows.filter((row) => row.status === status).length;

  return (
    <>
      <div className="shell__heading shell__heading--split">
        <div>
          <h1>Promociones</h1>
          <p>Descuentos que las cajas aplican solas al cobrar. Cada producto recibe una sola promoción: la de mayor prioridad.</p>
        </div>
        <Link className="button" href="/promotions/new">
          Nueva promoción
        </Link>
      </div>

      <RegisterVersionBanner />

      {params.saved && (
        <p className="notice notice--ok" role="status">
          Promoción guardada. Las cajas la reciben en su siguiente sincronización.
        </p>
      )}

      {!result.ok ? (
        <p className="notice notice--danger" role="alert">
          {failureErrors(result, 'update').form}
        </p>
      ) : rows.length === 0 ? (
        <div className="panel stack">
          <p className="panel__value">Aún no tienes promociones</p>
          <p className="panel__detail">Crea una para bajar el precio de un producto por unos días, sin cambiar su precio normal.</p>
        </div>
      ) : (
        <>
          <nav className="shell__nav" aria-label="Filtrar por estado">
            <Link href="/promotions" aria-current={filter === null ? 'page' : undefined}>
              Todas ({rows.length})
            </Link>
            {RULE_STATUSES.map(({ status, label }) => (
              <Link key={status} href={`/promotions?status=${status}`} aria-current={filter === status ? 'page' : undefined}>
                {label}s ({countOf(status)})
              </Link>
            ))}
          </nav>
          {shown.length === 0 ? (
            <p className="notice">No hay promociones en este estado.</p>
          ) : (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th scope="col">Promoción</th>
                    <th scope="col">Aplica a</th>
                    <th scope="col">Vigencia</th>
                    <th scope="col" className="table__number">
                      Prioridad
                    </th>
                    <th scope="col">Estado</th>
                    <th scope="col">
                      <span className="visually-hidden">Acciones</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map((row) => {
                    const status = RULE_STATUSES.find((entry) => entry.status === row.status)!;
                    return (
                      <tr key={row.id} data-testid="rule-row">
                        <td>
                          <span className="table__strong">{row.name}</span>
                          <br />
                          <span className="table__hint">
                            {row.action}
                            {row.couponOnly && ' · solo con cupón'}
                          </span>
                        </td>
                        <td>{row.target}</td>
                        <td>{row.validity}</td>
                        <td className="table__number">{row.priority ?? '—'}</td>
                        <td>
                          <span className={status.pill}>{status.label}</span>
                        </td>
                        <td>
                          <RuleRowActions
                            id={row.id}
                            name={row.name}
                            editable={row.editable}
                            toggle={toggleOf(row)}
                            setActive={setRuleActiveAction.bind(null, row.id, row.revision)}
                            archive={archiveRuleAction.bind(null, row.id)}
                          />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </>
  );
}
