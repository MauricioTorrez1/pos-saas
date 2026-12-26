import type { Metadata } from 'next';
import { parseMonth, parsePeriod, periodQuery } from '@/lib/accounting/accounting';
import { getAccountingApi } from '@/lib/server';
import { saveRfcAction } from '../actions';
import { Notices } from '../notices';
import { PeriodForm } from '../period-form';

export const metadata: Metadata = { title: 'Exportar para la contadora' };
export const dynamic = 'force-dynamic';

interface ExportPageProps {
  searchParams: Promise<{ from?: string; to?: string; month?: string; saved?: string; failed?: string; error?: string }>;
}

/**
 * The files for the accountant (F5-14, ADR 0150): CSV of the entries, the trial balance and the VAT for any period,
 * which open in Excel and import into accounting software; and the XML of the chart and of the trial balance of a month,
 * in the SAT format (Anexo 24, version 1.3), which her software seals and sends. They need the RFC of the business.
 */
export default async function ExportPage({ searchParams }: ExportPageProps) {
  const params = await searchParams;
  const period = parsePeriod(params.from, params.to);
  const month = parseMonth(params.month);
  const settings = await (await getAccountingApi()).settings();
  const rfc = settings.ok ? (settings.data.rfc ?? '') : '';
  const csv = (file: string) => `/accounting/export/download?file=${file}&${periodQuery(period)}`;
  const xml = (file: string, kind?: string) =>
    `/accounting/export/download?file=${file}&month=${month}${kind ? `&kind=${kind}` : ''}`;

  return (
    <>
      <div className="shell__heading">
        <h1>Exportar para la contadora</h1>
        <p>Archivos que la contadora abre en Excel o importa en su sistema contable.</p>
      </div>
      <Notices ok={params.saved ? 'RFC guardado.' : null} failed={params.failed} problem={params.error} />

      <form action={saveRfcAction} className="panel stack" aria-label="RFC del negocio">
        <h2 className="panel__label">RFC del negocio</h2>
        <div className="form__actions">
          <label className="field">
            <span>RFC</span>
            <input name="rfc" defaultValue={rfc} required minLength={12} maxLength={13} autoCapitalize="characters" />
          </label>
          <button type="submit" className="button button--quiet">
            Guardar RFC
          </button>
        </div>
      </form>

      <section className="panel stack" aria-labelledby="csv-label">
        <h2 id="csv-label" className="panel__label">
          Archivos CSV de un periodo
        </h2>
        <PeriodForm action="/accounting/export" period={period} />
        <p className="form__actions">
          <a className="button button--quiet" href={csv('entries.csv')} download>
            Pólizas (CSV)
          </a>
          <a className="button button--quiet" href={csv('trial-balance.csv')} download>
            Balanza (CSV)
          </a>
          <a className="button button--quiet" href={csv('vat-summary.csv')} download>
            IVA (CSV)
          </a>
        </p>
      </section>

      <section className="panel stack" aria-labelledby="xml-label">
        <h2 id="xml-label" className="panel__label">
          XML del SAT de un mes
        </h2>
        <form method="get" action="/accounting/export" className="form__actions">
          <label className="field">
            <span>Mes</span>
            <input type="month" name="month" defaultValue={month} required />
          </label>
          <button type="submit" className="button button--quiet">
            Elegir mes
          </button>
        </form>
        {rfc === '' ? (
          <p className="panel__detail">Guarda primero el RFC: los XML lo llevan.</p>
        ) : (
          <p className="form__actions">
            <a className="button button--quiet" href={xml('catalog.xml')} download>
              Catálogo de cuentas (XML)
            </a>
            <a className="button button--quiet" href={xml('trial-balance.xml', 'N')} download>
              Balanza normal (XML)
            </a>
          </p>
        )}
        <p className="panel__detail">
          Los XML van sin sello: el sistema de la contadora los firma con la e.firma al enviarlos. La balanza
          complementaria se pide con el mes ya enviado.
        </p>
      </section>
    </>
  );
}
