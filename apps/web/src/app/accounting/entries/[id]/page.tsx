import type { Metadata } from 'next';
import Link from 'next/link';
import { failureOf, failureText, formatCents, kindLabel, sourceLabel } from '@/lib/accounting/accounting';
import { getAccountingApi } from '@/lib/server';
import { reverseAction } from '../../actions';
import { Notices } from '../../notices';

export const metadata: Metadata = { title: 'Póliza' };
export const dynamic = 'force-dynamic';

interface EntryPageProps {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ recorded?: string; reversed?: string; failed?: string }>;
}

function okNotice(params: { recorded?: string; reversed?: string }): string | null {
  if (params.recorded) {
    return 'Póliza registrada.';
  }
  return params.reversed ? 'Póliza de reversa registrada. La original queda como estaba.' : null;
}

/** One entry with its lines and, while nothing reversed it, the form to reverse it (F5-12). */
export default async function EntryPage({ params, searchParams }: EntryPageProps) {
  const { id } = await params;
  const query = await searchParams;
  const result = await (await getAccountingApi()).entry(id);

  if (!result.ok) {
    return (
      <>
        <h1>Póliza</h1>
        <p className="notice notice--danger" role="alert">
          {failureText(failureOf(result.status))}
        </p>
        <Link href="/accounting">Volver a las pólizas</Link>
      </>
    );
  }
  const entry = result.data;
  const debits = entry.lines.reduce((sum, line) => sum + line.debitCents, 0);
  const credits = entry.lines.reduce((sum, line) => sum + line.creditCents, 0);
  const reversible = entry.reversedByEntryId === null && entry.reversesEntryId === null;

  return (
    <>
      <div className="shell__heading">
        <h1>
          Póliza {entry.number}: {entry.description}
        </h1>
        <p>
          {kindLabel(entry.kind)} · {sourceLabel(entry.source)} · {entry.date}
        </p>
      </div>
      <Notices ok={okNotice(query)} failed={query.failed} />
      {entry.note && (
        <p className="notice" data-testid="entry-note">
          {entry.note}
        </p>
      )}
      {entry.reversesEntryId && (
        <p>
          Reversa de la <Link href={`/accounting/entries/${entry.reversesEntryId}`}>póliza original</Link>.
        </p>
      )}
      {entry.reversedByEntryId && (
        <p>
          Esta póliza ya se reversó con <Link href={`/accounting/entries/${entry.reversedByEntryId}`}>otra póliza</Link>.
        </p>
      )}

      <div className="table-wrap">
        <table className="table" aria-label="Movimientos">
          <thead>
            <tr>
              <th>Cuenta</th>
              <th>Código SAT</th>
              <th>Concepto</th>
              <th className="table__number">Cargo</th>
              <th className="table__number">Abono</th>
            </tr>
          </thead>
          <tbody>
            {entry.lines.map((line) => (
              <tr key={line.number} data-testid="entry-line">
                <td>
                  {line.accountNumber} {line.accountName}
                </td>
                <td>{line.satCode}</td>
                <td>{line.description}</td>
                <td className="table__number">{line.debitCents > 0 ? formatCents(line.debitCents) : ''}</td>
                <td className="table__number">{line.creditCents > 0 ? formatCents(line.creditCents) : ''}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <th colSpan={3}>Sumas iguales</th>
              <th className="table__number" data-testid="entry-debits">
                {formatCents(debits)}
              </th>
              <th className="table__number">{formatCents(credits)}</th>
            </tr>
          </tfoot>
        </table>
      </div>

      {reversible && (
        <form action={reverseAction} className="panel stack">
          <input type="hidden" name="id" value={entry.id} />
          <label className="field">
            <span>Motivo de la reversa</span>
            <input name="reason" required maxLength={300} />
          </label>
          <p>
            <button type="submit" className="button button--quiet">
              Reversar póliza
            </button>
          </p>
        </form>
      )}
      <p>
        <Link href="/accounting">Volver a las pólizas</Link>
      </p>
    </>
  );
}
