import type { Metadata } from 'next';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { AbcSection } from '@/components/analytics/abc-section';
import { CombosSection } from '@/components/analytics/combos-section';
import { ForecastSection } from '@/components/analytics/forecast-section';
import { MarginForm } from '@/components/analytics/margin-form';
import { ModelHealthCard } from '@/components/analytics/model-health-card';
import { OutcomesSection } from '@/components/analytics/outcomes-section';
import { SlowMoversSection } from '@/components/analytics/slow-movers-section';
import { createAnalyticsApi, readProductNames, type AnalyticsApi } from '@/lib/analytics/analytics-api';
import { businessToday, createComboDecisionsApi, pairStates, type ComboDecisionsApi } from '@/lib/analytics/combo-decisions';
import { toAbcRows, toComboRows, toForecastRows, toModelHealth, toSlowMoverRows, type NameLookup } from '@/lib/analytics/mapping';
import { createPricingSettingsApi, readMinMargin, type PricingSettingsApi } from '@/lib/analytics/pricing-settings-api';
import type { AnalyticsResult } from '@/lib/analytics/types';
import { loadOutcomes } from '@/lib/analytics/outcomes-loader';
import { createPromotionsApi } from '@/lib/promotions/promotions-api';
import { getConfig, requireSession } from '@/lib/server';
import { dismissComboAction } from './combo-actions';
import { marginAction } from './margin-actions';

export const metadata: Metadata = { title: 'Análisis' };
export const dynamic = 'force-dynamic';

type Tab = 'forecast' | 'abc' | 'slow' | 'combos' | 'outcomes';

const TABS: readonly { id: Tab; label: string }[] = [
  { id: 'forecast', label: 'Pronóstico' },
  { id: 'abc', label: 'ABC' },
  { id: 'slow', label: 'Lento movimiento' },
  { id: 'combos', label: 'Combos' },
  { id: 'outcomes', label: 'Resultados' },
];

interface AnalyticsPageProps {
  searchParams: Promise<{
    tab?: string | string[];
    q?: string | string[];
    metric?: string | string[];
    suggested_on?: string | string[];
    combo?: string | string[];
  }>;
}

function first(value: string | string[] | undefined): string {
  return (Array.isArray(value) ? value[0] : value)?.trim() ?? '';
}

type ComboNotice = 'approved' | 'dismissed' | 'dismiss_failed';

function readComboNotice(raw: string): ComboNotice | null {
  return raw === 'approved' || raw === 'dismissed' || raw === 'dismiss_failed' ? raw : null;
}

function readTab(raw: string): Tab {
  return TABS.some((tab) => tab.id === raw) ? (raw as Tab) : 'forecast';
}

/** An empty state when the analysis is simply not ready yet, an alert when something failed. */
function Failure({ result }: { result: Extract<AnalyticsResult<unknown>, { ok: false }> }) {
  const early = result.reason === 'not_trained' || result.reason === 'no_history';
  return early ? (
    <div className="panel stack" data-testid="analytics-empty">
      <p className="panel__value">Aún no hay datos</p>
      <p className="panel__detail">{result.message}</p>
    </div>
  ) : (
    <p className="notice notice--danger" role="alert">
      {result.message}
    </p>
  );
}

/**
 * Loads and draws the chosen tab; each tab calls only its own endpoint.
 *
 * @param tab - The open tab.
 * @param api - Client of the analytics service with the session token.
 * @param namesPromise - Product names, read from the core in parallel.
 * @param query - Product search of the forecast.
 * @param metric - Metric of the ABC.
 * @param pricing - Client of the core's pricing settings, for the minimum margin of the combos.
 * @param combos - Client of the owner's combo decisions, and the notice of the last one.
 */
async function renderTab(
  tab: Tab,
  api: AnalyticsApi,
  namesPromise: Promise<NameLookup>,
  query: string,
  metric: 'gross_profit' | 'revenue',
  pricing: PricingSettingsApi,
  combos: { api: ComboDecisionsApi; notice: ComboNotice | null },
): Promise<ReactNode> {
  if (tab === 'combos') {
    return renderCombos(api, namesPromise, pricing, combos);
  }
  if (tab === 'forecast') {
    const [result, names] = await Promise.all([api.demandForecast(), namesPromise]);
    return result.ok ? (
      <ForecastSection
        rows={toForecastRows(result.data, names, query)}
        query={query}
        insufficientHistory={result.data.insufficient_history}
      />
    ) : (
      <Failure result={result} />
    );
  }
  if (tab === 'abc') {
    const [result, names] = await Promise.all([api.abcClassification(metric), namesPromise]);
    return result.ok ? (
      <AbcSection summary={result.data.summary} rows={toAbcRows(result.data.products, names)} />
    ) : (
      <Failure result={result} />
    );
  }
  const [result, names] = await Promise.all([api.slowMovers(), namesPromise]);
  return result.ok ? (
    <SlowMoversSection summary={result.data.summary} rows={toSlowMoverRows(result.data.products, names)} />
  ) : (
    <Failure result={result} />
  );
}

/**
 * The «Combos» tab: the minimum margin stored in the core goes to the analytics service, which hides every combo
 * below it (ADR 0134, ADR 0136). The margin form shows even when the analysis cannot run yet. The owner's decisions
 * hide dismissed pairs and mark approved ones (F5-08, ADR 0149); without them every combo shows as undecided.
 */
async function renderCombos(
  api: AnalyticsApi,
  namesPromise: Promise<NameLookup>,
  pricing: PricingSettingsApi,
  combos: { api: ComboDecisionsApi; notice: ComboNotice | null },
): Promise<ReactNode> {
  const margin = await readMinMargin(pricing);
  const [result, names, decisions] = await Promise.all([api.combos(margin.basisPoints), namesPromise, combos.api.list()]);
  const states = pairStates(decisions.ok ? decisions.data : [], businessToday());
  const form = <MarginForm action={marginAction} basisPoints={margin.basisPoints} stored={margin.stored} />;
  return result.ok ? (
    <CombosSection
      summary={result.data.summary}
      rows={toComboRows(result.data.combos, names, result.data.summary.baskets)}
      marginForm={form}
      states={states}
      dismissAction={dismissComboAction}
      notice={combos.notice}
    />
  ) : (
    <div className="stack stack--wide">
      {form}
      <Failure result={result} />
    </div>
  );
}

/**
 * «Análisis», only for the owner: the analytics service's results for their own business. Every call leaves from this
 * server with the session token, and the service takes the tenant from that token, never from the request.
 */
export default async function AnalyticsPage({ searchParams }: AnalyticsPageProps) {
  const params = await searchParams;
  const tab = readTab(first(params.tab));
  const query = first(params.q);
  const metric = first(params.metric) === 'revenue' ? 'revenue' : 'gross_profit';
  const session = await requireSession();
  const config = getConfig();
  const api = createAnalyticsApi(config, session.accessToken);
  const pricing = createPricingSettingsApi(config, session.accessToken);
  const combos = { api: createComboDecisionsApi(config, session.accessToken), notice: readComboNotice(first(params.combo)) };

  const names = readProductNames(config, session.accessToken);
  const body =
    tab === 'outcomes'
      ? loadOutcomes(api, names, pricing, createPromotionsApi(config, session.accessToken), first(params.suggested_on)).then((parts) => <OutcomesSection {...parts} />)
      : renderTab(tab, api, names, query, metric, pricing, combos);
  const [health, content] = await Promise.all([api.modelHealth(), body]);

  return (
    <>
      <div className="shell__heading">
        <h1>Análisis</h1>
        <p>Qué se va a vender, qué sostiene la tienda y qué mercancía no sale. Solo con los datos de tu negocio.</p>
      </div>
      {health.ok ? (
        <ModelHealthCard health={toModelHealth(health.data)} />
      ) : (
        // On the forecast tab an untrained business is already explained below; once is enough.
        !(tab === 'forecast' && health.reason === 'not_trained') && <Failure result={health} />
      )}
      <nav className="analytics__tabs" aria-label="Secciones del análisis">
        {TABS.map((item) => (
          <Link key={item.id} href={`/analytics?tab=${item.id}`} aria-current={item.id === tab ? 'page' : undefined}>
            {item.label}
          </Link>
        ))}
      </nav>
      {content}
    </>
  );
}
