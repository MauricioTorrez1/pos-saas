import type { Metadata } from 'next';
import Link from 'next/link';
import { ComboApprovalForm } from '@/components/analytics/combo-approval-form';
import { RegisterVersionBanner } from '@/components/promotions/register-version-banner';
import {
  addDays,
  businessToday,
  centsToPesosText,
  createComboDecisionsApi,
  DEFAULT_VALIDITY_DAYS,
  readSuggestionParams,
  suggestionQuery,
} from '@/lib/analytics/combo-decisions';
import { formatBasisPoints } from '@/lib/analytics/margin';
import { formatCents } from '@/lib/invoicing/messages';
import { getConfig, requireSession } from '@/lib/server';
import { uuidv7 } from '@/lib/uuid7';
import { approveComboAction } from '../../combo-actions';

export const metadata: Metadata = { title: 'Aprobar combo' };
export const dynamic = 'force-dynamic';

interface ApprovePageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

function firstOf(params: Record<string, string | string[] | undefined>): Record<string, string | undefined> {
  return Object.fromEntries(Object.entries(params).map(([key, value]) => [key, Array.isArray(value) ? value[0] : value]));
}

function BackLink() {
  return <Link href="/analytics?tab=combos">Volver a los combos</Link>;
}

/**
 * Approves a suggested combo as a promotion (F5-08, ADR 0147). The core prices the pair with today's catalog and
 * proposes a price that keeps the owner's minimum margin; it checks that margin again when the owner saves.
 */
export default async function ApproveComboPage({ searchParams }: ApprovePageProps) {
  const picked = readSuggestionParams(firstOf(await searchParams));
  if (picked === null) {
    return (
      <div className="stack">
        <p className="notice notice--danger" role="alert">
          Este enlace no trae un combo completo. Ábrelo otra vez desde la pestaña «Combos».
        </p>
        <BackLink />
      </div>
    );
  }
  const session = await requireSession();
  const quote = await createComboDecisionsApi(getConfig(), session.accessToken).quote(picked.productIds);
  const today = businessToday();

  return (
    <>
      <div className="shell__heading">
        <h1>Aprobar combo</h1>
        <p>El combo se vuelve una promoción: las cajas cobran el precio que elijas cuando el cliente lleve los dos.</p>
      </div>
      <RegisterVersionBanner />
      {!quote.ok ? (
        <p className="notice notice--danger" role="alert">
          {quote.status === 403 ? 'Solo el dueño puede aprobar combos.' : 'No se pudo calcular el precio del combo con tu catálogo.'}
        </p>
      ) : (
        <div className="stack stack--wide">
          <section className="panel stack" aria-labelledby="combo-title">
            <h2 id="combo-title">{quote.data.items.map((item) => item.name).join(' + ')}</h2>
            <dl className="figures figures--compact">
              <div>
                <dt>Por separado, con IVA</dt>
                <dd data-testid="combo-regular">{formatCents(quote.data.regularPriceCents)}</dd>
              </div>
              <div>
                <dt>Tu margen mínimo</dt>
                <dd>{formatBasisPoints(quote.data.minMarginBp)}</dd>
              </div>
              <div>
                <dt>Precio más bajo que lo respeta</dt>
                <dd data-testid="combo-lowest">
                  {quote.data.lowestPriceCents === null ? '—' : formatCents(quote.data.lowestPriceCents)}
                </dd>
              </div>
            </dl>
            <p className="panel__detail">
              Se compraron juntos en {picked.suggestion.basketsTogether} tickets, {picked.suggestion.lift.toFixed(1)} veces más
              que por casualidad. Esa cifra queda guardada con la promoción para medir después si se cumplió.
            </p>
          </section>
          {quote.data.status === 'unknown_cost' ? (
            <p className="notice" role="status" data-testid="combo-quote-unknown-cost">
              A uno de los productos le falta el costo, así que no se sabe si el combo respeta tu margen. Captúralo en la
              caja (Inventario → «Productos sin costo») y vuelve.
            </p>
          ) : quote.data.status === 'below_minimum' || quote.data.suggestedPriceCents === null || quote.data.lowestPriceCents === null ? (
            <p className="notice" role="status" data-testid="combo-quote-below-minimum">
              Con los costos de hoy, ningún descuento respeta tu margen mínimo.
            </p>
          ) : (
            <ComboApprovalForm
              action={approveComboAction}
              id={uuidv7()}
              hidden={Object.fromEntries(new URLSearchParams(suggestionQuery(picked.productIds, picked.suggestion)))}
              price={centsToPesosText(quote.data.suggestedPriceCents)}
              validFrom={today}
              validUntil={addDays(today, DEFAULT_VALIDITY_DAYS - 1)}
              lowest={formatCents(quote.data.lowestPriceCents)}
            />
          )}
        </div>
      )}
      <BackLink />
    </>
  );
}
