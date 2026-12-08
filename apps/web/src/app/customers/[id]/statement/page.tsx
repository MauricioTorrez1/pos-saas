import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { PrintButton } from '@/components/receivables/print-button';
import { customerFailure } from '@/lib/customers/customer-form';
import { formatCents } from '@/lib/invoicing/messages';
import { dayOrNull, ENTRY_WORDS, METHOD_WORDS } from '@/lib/receivables/receivables';
import { getCustomersApi } from '@/lib/server';

export const metadata: Metadata = { title: 'Estado de cuenta' };
export const dynamic = 'force-dynamic';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE = new Intl.DateTimeFormat('es-MX', { dateStyle: 'medium', timeZone: 'America/Mexico_City' });

interface StatementPageProps {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ from?: string; to?: string }>;
}

/**
 * The statement of a customer, made to be printed or saved as a PDF from the browser (F2-10): what they owed before the
 * period, every charge and payment with the balance after it, and what they owe now by age. A card payment shows only the
 * folio of the terminal.
 */
export default async function StatementPage({ params, searchParams }: StatementPageProps) {
  const { id } = await params;
  const { from, to } = await searchParams;
  if (!UUID_PATTERN.test(id)) {
    notFound();
  }
  const api = await getCustomersApi();
  const result = await api.statement(id, dayOrNull(from), dayOrNull(to));
  if (!result.ok && result.status === 404) {
    notFound();
  }
  if (!result.ok) {
    return (
      <p className="notice notice--danger" role="alert">
        {customerFailure(result).message}
      </p>
    );
  }
  const statement = result.data;
  return (
    <article className="statement">
      <div className="shell__heading">
        <p className="no-print">
          <Link href={`/customers/${statement.customerId}`}>← {statement.name}</Link>
        </p>
        <h1>Estado de cuenta</h1>
        <p>
          {statement.name}
          {statement.phone === null ? '' : ` · ${statement.phone}`} · del {statement.from} al {statement.to}
        </p>
      </div>
      <form className="form__row no-print" method="get">
        <div className="field">
          <label htmlFor="from">Desde</label>
          <input id="from" name="from" type="date" defaultValue={statement.from} />
        </div>
        <div className="field">
          <label htmlFor="to">Hasta</label>
          <input id="to" name="to" type="date" defaultValue={statement.to} />
        </div>
        <button type="submit" className="button button--quiet">
          Ver periodo
        </button>
        <PrintButton />
      </form>
      <section className="panel">
        <table className="table" aria-label="Movimientos de la cuenta">
          <thead>
            <tr>
              <th scope="col">Fecha</th>
              <th scope="col">Movimiento</th>
              <th scope="col">Detalle</th>
              <th scope="col">Importe</th>
              <th scope="col">Saldo</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td colSpan={4}>Saldo anterior</td>
              <td className="mono">{formatCents(statement.openingBalanceCents)}</td>
            </tr>
            {statement.lines.map((line) => (
              <tr key={line.id}>
                <td>{DATE.format(new Date(line.occurredAt))}</td>
                <td>{ENTRY_WORDS[line.kind]}</td>
                <td>
                  {line.saleFolio === null ? '' : `Venta ${String(line.saleFolio)}`}
                  {line.method === null ? '' : `${METHOD_WORDS[line.method] ?? line.method}${line.reference === null ? '' : ` ${line.reference}`}`}
                </td>
                <td className="mono">{line.kind === 'charge' ? formatCents(line.amountCents) : `-${formatCents(line.amountCents)}`}</td>
                <td className="mono">{formatCents(line.balanceCents)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <th scope="row" colSpan={4}>
                Saldo al {statement.to}
              </th>
              <td className="mono">
                <strong>{formatCents(statement.closingBalanceCents)}</strong>
              </td>
            </tr>
          </tfoot>
        </table>
      </section>
      <section className="panel">
        <h2>Saldo de hoy por antigüedad</h2>
        <table className="table" aria-label="Saldo por antigüedad">
          <thead>
            <tr>
              <th scope="col">0 a 30 días</th>
              <th scope="col">31 a 60</th>
              <th scope="col">61 a 90</th>
              <th scope="col">Más de 90</th>
              <th scope="col">Límite</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td className="mono">{formatCents(statement.buckets.upTo30Cents)}</td>
              <td className="mono">{formatCents(statement.buckets.upTo60Cents)}</td>
              <td className="mono">{formatCents(statement.buckets.upTo90Cents)}</td>
              <td className="mono">{formatCents(statement.buckets.over90Cents)}</td>
              <td className="mono">{formatCents(statement.creditLimitCents)}</td>
            </tr>
          </tbody>
        </table>
      </section>
    </article>
  );
}
