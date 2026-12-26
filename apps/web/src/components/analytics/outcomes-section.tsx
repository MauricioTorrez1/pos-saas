import { formatCents } from '@pos-saas/money';
import type { ReactNode } from 'react';
import {
  formatRatio,
  formatSignedCents,
  type ComboOutcomeRow,
  type ForecastAccuracyRow,
  type PromotionOutcomeRow,
} from '@/lib/analytics/outcomes';
import type { AnalyticsResult, ComboOutcomeStatus } from '@/lib/analytics/types';

/** The forecast part, already mapped, or why it cannot show yet. */
export type ForecastPart =
  | { ok: true; rows: ForecastAccuracyRow[]; trend: string; accuracy: number | null; waiting: number }
  | Extract<AnalyticsResult<never>, { ok: false }>;

/** The combos part. */
export type CombosPart =
  | {
      ok: true;
      suggestedOn: string;
      followDays: number;
      complete: boolean;
      rows: ComboOutcomeRow[];
      counts: { status: ComboOutcomeStatus; label: string; count: number }[];
    }
  | Extract<AnalyticsResult<never>, { ok: false }>;

/** The promotions part; `noData` holds the service's sentence while the sales do not say which rule priced them. */
export type PromotionsPart =
  | { ok: true; rows: PromotionOutcomeRow[]; noData: string | null }
  | Extract<AnalyticsResult<never>, { ok: false }>;

interface OutcomesSectionProps {
  forecast: ForecastPart;
  combos: CombosPart;
  promotions: PromotionsPart;
}

/** The reasons that only mean «not yet», shown as an empty state instead of an alert. */
const EARLY = new Set(['not_trained', 'no_history', 'not_deployed', 'no_source', 'not_configured']);

function Waiting({ part, testId }: { part: Extract<AnalyticsResult<never>, { ok: false }>; testId: string }) {
  return EARLY.has(part.reason) ? (
    <div className="panel stack" data-testid={testId}>
      <p className="panel__value">Aún no hay resultados</p>
      <p className="panel__detail">{part.message}</p>
    </div>
  ) : (
    <p className="notice notice--danger" role="alert">
      {part.message}
    </p>
  );
}

function Card({ title, id, children }: { title: string; id: string; children: ReactNode }) {
  return (
    <section className="stack" aria-labelledby={id} data-testid={id}>
      <h2 id={id}>{title}</h2>
      {children}
    </section>
  );
}

/**
 * «Resultados» (F5-09, ADR 0143): whether the suggestions worked. The forecast's accuracy per version against the naive
 * forecast, what became of the combos suggested a few weeks ago, and what each promotion did to sales and margin.
 * Each part waits on its own: a business with a forecast but no promotions yet still sees its accuracy.
 */
export function OutcomesSection({ forecast, combos, promotions }: OutcomesSectionProps) {
  return (
    <div className="stack stack--wide">
      <Card title="Precisión del pronóstico" id="outcomes-forecast">
        {!forecast.ok ? (
          <Waiting part={forecast} testId="outcomes-forecast-empty" />
        ) : forecast.rows.length === 0 ? (
          <div className="panel stack" data-testid="outcomes-forecast-empty">
            <p className="panel__value">Aún no hay semanas cerradas</p>
            <p className="panel__detail">
              {forecast.waiting} pronóstico(s) esperan a que termine su primera semana para calificarse.
            </p>
          </div>
        ) : (
          <>
            <p className="panel__detail">
              Acierto total: <strong>{formatRatio(forecast.accuracy)}</strong> · Tendencia: <strong>{forecast.trend}</strong>
            </p>
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th scope="col">Versión</th>
                    <th scope="col">Desde la semana</th>
                    <th scope="col" className="table__number">
                      Acierto
                    </th>
                    <th scope="col" className="table__number">
                      Repetir la semana pasada
                    </th>
                    <th scope="col">¿Le ganó?</th>
                  </tr>
                </thead>
                <tbody>
                  {forecast.rows.map((row) => (
                    <tr key={row.version} data-testid="outcomes-forecast-row">
                      <td>{row.version}</td>
                      <td>{row.firstWeek}</td>
                      <td className="table__number">{formatRatio(row.accuracy)}</td>
                      <td className="table__number">{formatRatio(row.naiveAccuracy)}</td>
                      <td>{row.beatsNaive === null ? '—' : row.beatsNaive ? 'Sí' : 'No'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </Card>

      <Card title="Combos sugeridos" id="outcomes-combos">
        {!combos.ok ? (
          <Waiting part={combos} testId="outcomes-combos-empty" />
        ) : (
          <>
            <p className="panel__detail">
              Combos sugeridos el {combos.suggestedOn}, seguidos {combos.followDays} días
              {combos.complete ? '.' : ' (la ventana aún no termina).'}
            </p>
            <ul className="analytics__chips" aria-label="Qué pasó con los combos">
              {combos.counts.map((count) => (
                <li key={count.status} className="pill">
                  {count.label}: {count.count}
                </li>
              ))}
            </ul>
            {combos.rows.length === 0 ? (
              <p className="notice">Ese día no se sugirió ningún combo.</p>
            ) : (
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th scope="col">Combo</th>
                      <th scope="col" className="table__number">
                        Fuerza sugerida
                      </th>
                      <th scope="col" className="table__number">
                        Fuerza después
                      </th>
                      <th scope="col">Qué pasó</th>
                    </tr>
                  </thead>
                  <tbody>
                    {combos.rows.map((row) => (
                      <tr key={row.rank} data-testid="outcomes-combo-row">
                        <td>{row.pair}</td>
                        <td className="table__number">{row.suggestedLift.toFixed(2)}</td>
                        <td className="table__number">{row.realizedLift === null ? '—' : row.realizedLift.toFixed(2)}</td>
                        <td>{row.label}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </Card>

      <Card title="Promociones" id="outcomes-promotions">
        {!promotions.ok ? (
          <Waiting part={promotions} testId="outcomes-promotions-empty" />
        ) : promotions.noData !== null || promotions.rows.length === 0 ? (
          <div className="panel stack" data-testid="outcomes-promotions-empty">
            <p className="panel__value">Aún no hay promociones que medir</p>
            <p className="panel__detail">
              {promotions.noData ?? 'Ninguna venta se ha cobrado todavía con una promoción.'}
            </p>
          </div>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">Promoción</th>
                  <th scope="col">Periodo</th>
                  <th scope="col" className="table__number">
                    Ventas con la promoción
                  </th>
                  <th scope="col" className="table__number">
                    Venta de sus productos
                  </th>
                  <th scope="col" className="table__number">
                    Aumento frente al resto
                  </th>
                  <th scope="col" className="table__number">
                    Cambio en margen
                  </th>
                  <th scope="col">Estado</th>
                </tr>
              </thead>
              <tbody>
                {promotions.rows.map((row) => (
                  <tr key={row.ruleId} data-testid="outcomes-promotion-row">
                    <td>{row.name}</td>
                    <td>{row.period}</td>
                    <td className="table__number">{row.promotedSales}</td>
                    <td className="table__number">{formatCents(row.revenueCents)}</td>
                    <td className="table__number">{formatRatio(row.uplift, true)}</td>
                    <td className="table__number">{formatSignedCents(row.marginChangeCents)}</td>
                    <td>{row.status}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}
