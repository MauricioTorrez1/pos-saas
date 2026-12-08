import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { CustomerForm } from '@/components/customers/customer-form';
import { EraseCustomerButton } from '@/components/customers/erase-customer-button';
import { CreditLimitForm } from '@/components/receivables/credit-limit-form';
import { customerFailure, HISTORY_KIND_WORDS } from '@/lib/customers/customer-form';
import { formatCents } from '@/lib/invoicing/messages';
import { getCustomersApi, getMe } from '@/lib/server';
import { eraseCustomerAction, setCreditLimitAction, updateCustomerAction } from '../actions';

export const metadata: Metadata = { title: 'Cliente' };
export const dynamic = 'force-dynamic';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_TIME = new Intl.DateTimeFormat('es-MX', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'America/Mexico_City' });

interface CustomerPageProps {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ created?: string; saved?: string; erased?: string; limit?: string; page?: string }>;
}

function pageIndex(raw: string | undefined): number {
  const value = Number.parseInt(raw ?? '', 10);
  return Number.isFinite(value) && value > 1 ? value - 1 : 0;
}

/** One customer: their data, the form to change it, the erasure for the owner and their history (F2-04, F2-05). */
export default async function CustomerPage({ params, searchParams }: CustomerPageProps) {
  const { id } = await params;
  const flags = await searchParams;
  if (!UUID_PATTERN.test(id)) {
    notFound();
  }
  const page = pageIndex(flags.page);
  const [api, me] = await Promise.all([getCustomersApi(), getMe()]);
  const [result, history] = await Promise.all([api.get(id), api.history(id, page)]);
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
  const customer = result.data;
  const isOwner = me.status === 'ok' && me.role === 'owner';
  const update = updateCustomerAction.bind(null, customer.id);
  const erase = eraseCustomerAction.bind(null, customer.id, customer.revision);
  const setLimit = setCreditLimitAction.bind(null, customer.id, customer.revision);

  return (
    <>
      <div className="shell__heading">
        <p>
          <Link href="/customers">← Clientes</Link>
        </p>
        <h1>{customer.erased ? 'Cliente borrado' : customer.name}</h1>
        <p>
          Versión {customer.revision} · aceptó el aviso de privacidad (versión {customer.privacyNoticeVersion}) el{' '}
          {DATE_TIME.format(new Date(customer.privacyAcceptedAt))}
        </p>
      </div>
      {flags.created && <p className="notice notice--ok" role="status">Cliente guardado.</p>}
      {flags.saved && <p className="notice notice--ok" role="status">Cambios guardados.</p>}
      {flags.erased && <p className="notice notice--ok" role="status">Los datos personales del cliente se borraron.</p>}
      {flags.limit && <p className="notice notice--ok" role="status">Límite de crédito guardado.</p>}

      {customer.erased ? (
        <section className="panel">
          <p>Este cliente pidió borrar sus datos. Sus compras siguen en el historial, sin nombre ni teléfono.</p>
        </section>
      ) : (
        <section className="panel stack" aria-labelledby="edit-title">
          <h2 id="edit-title">Datos del cliente</h2>
          <CustomerForm action={update} customer={customer} />
          {isOwner && <EraseCustomerButton action={erase} customerName={customer.name} />}
        </section>
      )}

      <section className="panel stack" aria-labelledby="credit-title">
        <h2 id="credit-title">Crédito</h2>
        <p>
          Límite de crédito: <strong>{formatCents(customer.creditLimitCents)}</strong>.{' '}
          <Link href={`/customers/${customer.id}/statement`}>Ver estado de cuenta</Link>
        </p>
        {isOwner && !customer.erased && (
          <CreditLimitForm action={setLimit} current={formatCents(customer.creditLimitCents).replace(/[$,\s]/gu, '')} />
        )}
      </section>

      <section className="panel stack" aria-labelledby="history-title">
        <h2 id="history-title">Historial</h2>
        {!history.ok ? (
          <p className="notice notice--danger" role="alert">
            {customerFailure(history).message}
          </p>
        ) : history.data.items.length === 0 ? (
          <p>Todavía no tiene compras.</p>
        ) : (
          <>
            <p>
              Compró {formatCents(history.data.purchasedCents)} en total; se le devolvieron{' '}
              {formatCents(history.data.returnedCents)}.
            </p>
            <table className="table" aria-label="Historial del cliente">
              <thead>
                <tr>
                  <th scope="col">Fecha</th>
                  <th scope="col">Movimiento</th>
                  <th scope="col">Folio</th>
                  <th scope="col">Importe</th>
                  <th scope="col">Estado</th>
                </tr>
              </thead>
              <tbody>
                {history.data.items.map((entry) => (
                  <tr key={`${entry.kind}-${entry.id}`}>
                    <td>{DATE_TIME.format(new Date(entry.at))}</td>
                    <td>{HISTORY_KIND_WORDS[entry.kind]}</td>
                    <td className="mono">{entry.folio}</td>
                    <td className="mono">{entry.totalCents === null ? '—' : formatCents(entry.totalCents)}</td>
                    <td>{entry.status ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <nav className="shell__nav" aria-label="Páginas del historial">
              {page > 0 && <Link href={`/customers/${customer.id}?page=${String(page)}`}>Anterior</Link>}
              {(page + 1) * history.data.size < history.data.total && (
                <Link href={`/customers/${customer.id}?page=${String(page + 2)}`}>Siguiente</Link>
              )}
            </nav>
          </>
        )}
      </section>
    </>
  );
}
