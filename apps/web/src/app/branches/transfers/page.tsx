import type { Metadata } from 'next';
import Link from 'next/link';
import { formatMoment } from '@/lib/alerts/alerts';
import { branchFailureOf, branchFailureText, parseTransferFilter, TRANSFER_FILTERS, transferStatusLabel } from '@/lib/branches/branches';
import { getBranchesApi } from '@/lib/server';

export const metadata: Metadata = { title: 'Traspasos' };
export const dynamic = 'force-dynamic';

interface TransfersPageProps {
  searchParams: Promise<{ status?: string | string[] }>;
}

/**
 * The transfers between branches, newest first (F4-06, ADR 0151). The registers send and receive them, even without
 * internet; here the owner sees which are on their way and which arrived with differences.
 */
export default async function TransfersPage({ searchParams }: TransfersPageProps) {
  const params = await searchParams;
  const filter = parseTransferFilter(params.status);
  const api = await getBranchesApi();
  const [branches, transfers] = await Promise.all([api.list(), api.transfers(filter, null)]);
  const names = new Map(branches.ok ? branches.data.map((branch) => [branch.id, branch.name]) : []);

  return (
    <>
      <div className="shell__heading">
        <h1>Traspasos</h1>
        <p>La caja de la sucursal que envía los da de alta, y la de la sucursal que recibe cuenta lo que llegó.</p>
      </div>
      <nav className="shell__nav" aria-label="Filtrar por estado">
        <Link href="/branches/transfers" aria-current={filter === null ? 'page' : undefined}>
          Todos
        </Link>
        {TRANSFER_FILTERS.map(({ status, label }) => (
          <Link key={status} href={`/branches/transfers?status=${status}`} aria-current={filter === status ? 'page' : undefined}>
            {label}
          </Link>
        ))}
      </nav>
      {!transfers.ok ? (
        <p className="notice notice--danger" role="alert">
          {branchFailureText(branchFailureOf(transfers.status))}
        </p>
      ) : transfers.data.length === 0 ? (
        <p className="panel">{filter ? 'No hay traspasos en este estado.' : 'Todavía no hay traspasos.'}</p>
      ) : (
        <ul className="stack" aria-label="Traspasos">
          {transfers.data.map((transfer) => (
            <li key={transfer.id} className="panel stack" data-testid="transfer-row">
              <p className="panel__label">
                {transferStatusLabel(transfer.status)} · salió {formatMoment(transfer.sentAt)}
              </p>
              <p className="panel__value">
                <Link href={`/branches/transfers/${transfer.id}`}>
                  {names.get(transfer.sourceBranchId) ?? 'Sucursal'} → {names.get(transfer.destinationBranchId) ?? 'Sucursal'}
                </Link>
              </p>
              <p className="panel__detail">
                {transfer.lines.length} producto{transfer.lines.length === 1 ? '' : 's'}
                {transfer.note ? ` · ${transfer.note}` : ''}
              </p>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
