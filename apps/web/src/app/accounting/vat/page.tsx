import type { Metadata } from 'next';
import { failureOf, failureText, formatCents, parsePeriod } from '@/lib/accounting/accounting';
import { getAccountingApi } from '@/lib/server';
import { PeriodForm } from '../period-form';

export const metadata: Metadata = { title: 'IVA' };
export const dynamic = 'force-dynamic';

interface VatPageProps {
  searchParams: Promise<{ from?: string; to?: string }>;
}

/**
 * The VAT of a period (F5-14): the sales base of each rate, the VAT collected (trasladado cobrado) and the creditable
 * VAT paid (acreditable pagado), on a cash basis, and what would be left to pay. The accountant files the return.
 */
export default async function VatPage({ searchParams }: VatPageProps) {
  const params = await searchParams;
  const period = parsePeriod(params.from, params.to);
  const result = await (await getAccountingApi()).vatSummary(period.from, period.to);

  return (
    <>
      <div className="shell__heading">
        <h1>IVA</h1>
        <p>
          Base de cada tasa y el IVA del periodo según lo efectivamente cobrado y pagado. Es una guía para la contadora, no
          la declaración.
        </p>
      </div>
      <PeriodForm action="/accounting/vat" period={period} />
      {!result.ok ? (
        <p className="notice notice--danger" role="alert">
          {failureText(failureOf(result.status))}
        </p>
      ) : (
        <>
          <div className="table-wrap">
            <table className="table" aria-label="Bases por tasa">
              <thead>
                <tr>
                  <th>Tasa</th>
                  <th className="table__number">Ventas</th>
                  <th className="table__number">Devoluciones</th>
                  <th className="table__number">Base neta</th>
                </tr>
              </thead>
              <tbody>
                {result.data.bases.map((base) => (
                  <tr key={base.rate} data-testid="vat-base">
                    <td>{base.rate}</td>
                    <td className="table__number">{formatCents(base.salesCents)}</td>
                    <td className="table__number">{formatCents(base.returnsCents)}</td>
                    <td className="table__number">{formatCents(base.netCents)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="grid">
            <section className="panel">
              <h2 className="panel__label">IVA trasladado cobrado</h2>
              <p className="panel__value" data-testid="vat-collected">
                {formatCents(result.data.collectedCents)}
              </p>
              <p className="panel__detail">
                Por cobrar al cierre: {formatCents(result.data.uncollectedBalanceCents)} (ventas a crédito).
              </p>
            </section>
            <section className="panel">
              <h2 className="panel__label">IVA acreditable pagado</h2>
              <p className="panel__value" data-testid="vat-creditable">
                {formatCents(result.data.creditablePaidCents)}
              </p>
              <p className="panel__detail">
                Pendiente de pago a proveedores: {formatCents(result.data.creditablePendingCents)}.
              </p>
            </section>
            <section className="panel">
              <h2 className="panel__label">{result.data.payableCents >= 0 ? 'IVA a cargo' : 'IVA a favor'}</h2>
              <p className="panel__value" data-testid="vat-payable">
                {formatCents(Math.abs(result.data.payableCents))}
              </p>
              <p className="panel__detail">Cobrado menos acreditable, antes de retenciones y saldos de meses anteriores.</p>
            </section>
          </div>
        </>
      )}
    </>
  );
}
