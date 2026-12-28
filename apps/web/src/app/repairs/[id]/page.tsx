import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { RepairPhotoGallery } from '@/components/repairs/repair-photo-gallery';
import { failureMessage } from '@/lib/catalog/core-api';
import { formatCents } from '@/lib/invoicing/messages';
import { statusLabel } from '@/lib/repair-status/repair-status';
import { photoLoadOf } from '@/lib/repairs/repairs';
import { getRepairsApi } from '@/lib/server';
import { refreshPhotosAction } from '../actions';

export const metadata: Metadata = { title: 'Reparación' };
export const dynamic = 'force-dynamic';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_TIME = new Intl.DateTimeFormat('es-MX', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'America/Mexico_City' });

interface RepairPageProps {
  params: Promise<{ id: string }>;
}

/** One repair order: what was received, its state and, for whoever may see them, the intake photos (ADR 0164, 0167). */
export default async function RepairPage({ params }: RepairPageProps) {
  const { id } = await params;
  if (!UUID_PATTERN.test(id)) {
    notFound();
  }
  const api = await getRepairsApi();
  const [result, photos] = await Promise.all([api.get(id), api.photos(id)]);
  if (!result.ok && result.status === 404) {
    notFound();
  }
  if (!result.ok) {
    return (
      <p className="notice notice--danger" role="alert">
        {failureMessage(result, 'No pudimos cargar la reparación. Intenta de nuevo.')}
      </p>
    );
  }
  const order = result.data;
  const photoLoad = photoLoadOf(photos);
  const refresh = refreshPhotosAction.bind(null, order.id);

  return (
    <>
      <div className="shell__heading">
        <p>
          <Link href="/repairs">← Reparaciones</Link>
        </p>
        <h1>
          Reparación <span className="mono">{order.folio}</span>
        </h1>
        <p>
          {statusLabel(order.status)} desde el {DATE_TIME.format(new Date(order.statusAt))}
        </p>
      </div>

      <section className="panel stack" aria-labelledby="order-title">
        <h2 id="order-title">Lo que se recibió</h2>
        <dl className="details" data-testid="repair-detail">
          <dt>Cliente</dt>
          <dd>{order.customerName}</dd>
          {order.customerPhone !== null && (
            <>
              <dt>Teléfono</dt>
              <dd className="mono">{order.customerPhone}</dd>
            </>
          )}
          <dt>Equipo</dt>
          <dd>{order.device}</dd>
          {order.serialNumber !== null && (
            <>
              <dt>Número de serie</dt>
              <dd className="mono">{order.serialNumber}</dd>
            </>
          )}
          {order.accessories !== null && (
            <>
              <dt>Accesorios</dt>
              <dd>{order.accessories}</dd>
            </>
          )}
          <dt>Falla que reporta</dt>
          <dd>{order.reportedFault}</dd>
          {order.condition !== null && (
            <>
              <dt>Cómo llegó</dt>
              <dd>{order.condition}</dd>
            </>
          )}
          <dt>Presupuesto</dt>
          <dd>{order.estimateCents === null ? 'Sin presupuesto todavía' : formatCents(order.estimateCents)}</dd>
          <dt>Anticipo</dt>
          <dd>{formatCents(order.depositCents)}</dd>
          <dt>Recibido</dt>
          <dd>{DATE_TIME.format(new Date(order.receivedAt))}</dd>
        </dl>
        {order.customerErased && <p>El cliente pidió borrar sus datos: la orden ya no guarda su nombre, su teléfono ni sus fotos.</p>}
      </section>

      {photoLoad.kind !== 'forbidden' && (
        <section className="panel stack" aria-labelledby="photos-title">
          <h2 id="photos-title">Fotos de recepción</h2>
          <RepairPhotoGallery initial={photoLoad} refresh={refresh} />
        </section>
      )}
    </>
  );
}
