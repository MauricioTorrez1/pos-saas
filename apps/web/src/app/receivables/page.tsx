import type { Metadata } from 'next';
import Link from 'next/link';
import { customerFailure } from '@/lib/customers/customer-form';
import { formatCents } from '@/lib/invoicing/messages';
import { totalOf } from '@/lib/receivables/receivables';
import { getCustomersApi } from '@/lib/server';

export const metadata: Metadata = { title: 'Por cobrar' };
export const dynamic = 'force-dynamic';

/** What every customer owes, by age: 0–30, 31–60, 61–90 and more than 90 days (F2-10, ADR 0094). */
export default async function ReceivablesPage() {
  const api = await getCustomersApi();
  const result = await api.aging();
  if (!result.ok) {
    return (
      <p className="notice notice--danger" role="alert">
        {customerFailure(result).message}
      </p>
    );
  }
  const aging = result.data;
  return (
    <>
      <div className="shell__heading">
        <h1>Por cobrar</h1>
        <p>
          Saldos al {aging.asOf}. Lo más viejo se paga primero: cada abono cubre la compra más antigua.
        </p>
      </div>
      <section className="panel">
        {aging.rows.length === 0 ? (
          <p>Nadie debe nada.</p>
        ) : (
          <table className="table" aria-label="Antigüedad de saldos">
            <thead>
              <tr>
                <th scope="col">Cliente</th>
                <th scope="col">0 a 30 días</th>
                <th scope="col">31 a 60</th>
                <th scope="col">61 a 90</th>
                <th scope="col">Más de 90</th>
                <th scope="col">Saldo</th>
                <th scope="col">Límite</th>
              </tr>
            </thead>
            <tbody>
              {aging.rows.map((row) => (
                <tr key={row.customerId}>
                  <td>
                    <Link href={`/customers/${row.customerId}/statement`}>{row.name}</Link>
                    {row.overLimit && <span className="badge badge--danger"> Pasa su límite</span>}
                  </td>
                  <td className="mono">{formatCents(row.buckets.upTo30Cents)}</td>
                  <td className="mono">{formatCents(row.buckets.upTo60Cents)}</td>
                  <td className="mono">{formatCents(row.buckets.upTo90Cents)}</td>
                  <td className="mono">{formatCents(row.buckets.over90Cents)}</td>
                  <td className="mono">
                    <strong>{formatCents(totalOf(row.buckets))}</strong>
                  </td>
                  <td className="mono">{formatCents(row.creditLimitCents)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <th scope="row">Total</th>
                <td className="mono">{formatCents(aging.totals.upTo30Cents)}</td>
                <td className="mono">{formatCents(aging.totals.upTo60Cents)}</td>
                <td className="mono">{formatCents(aging.totals.upTo90Cents)}</td>
                <td className="mono">{formatCents(aging.totals.over90Cents)}</td>
                <td className="mono">
                  <strong>{formatCents(totalOf(aging.totals))}</strong>
                </td>
                <td />
              </tr>
            </tfoot>
          </table>
        )}
      </section>
    </>
  );
}
