import type { Metadata } from 'next';
import Link from 'next/link';
import { formatMoment } from '@/lib/alerts/alerts';
import { branchFailureOf, branchFailureText, formatMilli, transferStatusLabel } from '@/lib/branches/branches';
import { getBranchesApi } from '@/lib/server';

export const metadata: Metadata = { title: 'Traspaso' };
export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** One transfer with what left, what arrived of each line and the lots and serials that traveled (F4-06). */
export default async function TransferPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const api = await getBranchesApi();
  const [branches, transfer] = await Promise.all([api.list(), UUID.test(id) ? api.transfer(id) : Promise.resolve(null)]);
  const names = new Map(branches.ok ? branches.data.map((branch) => [branch.id, branch.name]) : []);

  if (transfer === null || !transfer.ok) {
    return (
      <>
        <p className="notice notice--danger" role="alert">
          {branchFailureText(transfer === null ? 'not_found' : branchFailureOf(transfer.status))}
        </p>
        <Link href="/branches/transfers">Volver a los traspasos</Link>
      </>
    );
  }
  const data = transfer.data;
  return (
    <>
      <div className="shell__heading">
        <h1>
          {names.get(data.sourceBranchId) ?? 'Sucursal'} → {names.get(data.destinationBranchId) ?? 'Sucursal'}
        </h1>
        <p data-testid="transfer-status">
          {transferStatusLabel(data.status)} · salió {formatMoment(data.sentAt)}
          {data.receivedAt ? ` · llegó ${formatMoment(data.receivedAt)}` : ''}
        </p>
        {data.note && <p>Nota al enviar: {data.note}</p>}
        {data.receivedNote && <p>Nota al recibir: {data.receivedNote}</p>}
      </div>
      <table className="table table-wrap" aria-label="Productos del traspaso">
        <thead>
          <tr>
            <th scope="col">Producto</th>
            <th scope="col">Salió</th>
            <th scope="col">Llegó</th>
            <th scope="col">Lotes o series</th>
          </tr>
        </thead>
        <tbody>
          {data.lines.map((line) => (
            <tr key={line.lineId} data-testid="transfer-line">
              <th scope="row">{line.productName ?? 'Producto sin nombre'}</th>
              <td>{formatMilli(line.quantityMilli, line.unit)}</td>
              <td>{line.receivedMilli === null ? 'En camino' : formatMilli(line.receivedMilli, line.unit)}</td>
              <td>
                {[...line.lots.map((lot) => `Lote ${lot.code} ${formatMilli(lot.quantityMilli, line.unit)}`), ...line.serials].join(', ') || '—'}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <Link href="/branches/transfers">Volver a los traspasos</Link>
    </>
  );
}
