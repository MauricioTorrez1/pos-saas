import type { Metadata } from 'next';
import { failureOf, failureText, formatCents, parsePeriod } from '@/lib/accounting/accounting';
import { getAccountingApi } from '@/lib/server';
import { PeriodForm } from '../period-form';

export const metadata: Metadata = { title: 'Balanza de comprobación' };
export const dynamic = 'force-dynamic';

interface TrialBalancePageProps {
  searchParams: Promise<{ from?: string; to?: string }>;
}

/**
 * The trial balance (balanza de comprobación) of a period, computed from the entries (F5-13): each account's opening
 * balance, its debits and credits in the period, and its closing balance. Debits always equal credits.
 */
export default async function TrialBalancePage({ searchParams }: TrialBalancePageProps) {
  const params = await searchParams;
  const period = parsePeriod(params.from, params.to);
  const result = await (await getAccountingApi()).trialBalance(period.from, period.to);

  return (
    <>
      <div className="shell__heading">
        <h1>Balanza de comprobación</h1>
        <p>Saldos de cada cuenta en el periodo. Los saldos se muestran según la naturaleza de la cuenta.</p>
      </div>
      <PeriodForm action="/accounting/trial-balance" period={period} />
      {!result.ok ? (
        <p className="notice notice--danger" role="alert">
          {failureText(failureOf(result.status))}
        </p>
      ) : result.data.rows.length === 0 ? (
        <div className="panel">
          <p className="panel__value">Sin movimientos en este periodo</p>
        </div>
      ) : (
        <div className="table-wrap">
          <table className="table" aria-label="Balanza">
            <thead>
              <tr>
                <th>Cuenta</th>
                <th>Código SAT</th>
                <th className="table__number">Saldo inicial</th>
                <th className="table__number">Cargos</th>
                <th className="table__number">Abonos</th>
                <th className="table__number">Saldo final</th>
              </tr>
            </thead>
            <tbody>
              {result.data.rows.map((row) => (
                <tr key={row.accountId} data-testid="balance-row">
                  <td>{row.level === 1 ? <strong>{`${row.number} ${row.name}`}</strong> : `${row.number} ${row.name}`}</td>
                  <td>{row.satCode}</td>
                  <td className="table__number">{formatCents(row.openingCents)}</td>
                  <td className="table__number">{formatCents(row.debitCents)}</td>
                  <td className="table__number">{formatCents(row.creditCents)}</td>
                  <td className="table__number">{formatCents(row.closingCents)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <th colSpan={3}>Sumas iguales</th>
                <th className="table__number" data-testid="balance-debits">
                  {formatCents(result.data.debitCents)}
                </th>
                <th className="table__number" data-testid="balance-credits">
                  {formatCents(result.data.creditCents)}
                </th>
                <th />
              </tr>
            </tfoot>
          </table>
        </div>
      )}
    </>
  );
}
