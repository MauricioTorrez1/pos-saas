import { createCoreCaller, type CoreResult } from '../catalog/core-api';
import type { PanelConfig } from '../config';

/** A record behind an alert: a sale, a return, a cash cut, a withdrawal or a price change (ADR 0146). */
export interface EvidenceItem {
  kind: 'sale' | 'return' | 'cut' | 'cash_out' | 'price_change' | string;
  id: string;
  /** When it happened, ISO 8601. */
  at: string;
  amountCents: number | null;
  label: string;
  /** The product of a price change, to link it to the catalog. */
  productId: string | null;
}

/** An alert as `GET /fraud-alerts` returns it. */
export interface FraudAlert {
  id: string;
  rule: string;
  userId: string | null;
  userName: string | null;
  summary: string;
  explanation: string;
  evidence: { numbers?: Record<string, unknown>; items?: EvidenceItem[] };
  businessDate: string;
  detectedAt: string;
  status: 'open' | 'acknowledged' | 'dismissed';
  resolvedBy: string | null;
  resolvedAt: string | null;
  resolutionNote: string | null;
  emailed: boolean;
}

/** The thresholds the owner chooses, as `GET /fraud-alerts/settings` returns them. */
export interface FraudAlertThresholds {
  returnSpikeEnabled: boolean;
  returnSpikeMinCount: number;
  returnSpikeMultiplierPct: number;
  cutShortageEnabled: boolean;
  cutShortageMinCents: number;
  cutShortageMinCount: number;
  priceDropEnabled: boolean;
  priceDropMinPct: number;
  offHoursEnabled: boolean;
  offHoursMaxShareBp: number;
  dailyCap: number;
  emailEnabled: boolean;
}

/** A client of the fraud alert endpoints bound to one request's token. Server-side only. */
export interface AlertsApi {
  list(status: FraudAlert['status'] | null): Promise<CoreResult<FraudAlert[]>>;
  get(id: string): Promise<CoreResult<FraudAlert>>;
  review(id: string, action: 'acknowledge' | 'dismiss', note: string | null): Promise<CoreResult<FraudAlert>>;
  evaluate(): Promise<CoreResult<{ created: number }>>;
  settings(): Promise<CoreResult<FraudAlertThresholds>>;
  changeSettings(thresholds: FraudAlertThresholds): Promise<CoreResult<FraudAlertThresholds>>;
}

/**
 * Creates a client of `/fraud-alerts`. Only the owner holds `fraud.alert.manage`, so the core answers 403 to anyone
 * else, whatever the panel shows.
 *
 * @param config - Panel settings; only `coreApiUrl` is used.
 * @param accessToken - Access token of the session.
 * @param fetcher - HTTP client; tests pass a fake.
 */
export function createAlertsApi(config: PanelConfig, accessToken: string, fetcher: typeof fetch = fetch): AlertsApi {
  const call = createCoreCaller(config, accessToken, fetcher);
  const alertPath = (id: string) => `/fraud-alerts/${encodeURIComponent(id)}`;
  return {
    list(status) {
      return call<FraudAlert[]>(status ? `/fraud-alerts?status=${status}` : '/fraud-alerts');
    },
    get(id) {
      return call<FraudAlert>(alertPath(id));
    },
    review(id, action, note) {
      return call<FraudAlert>(`${alertPath(id)}/${action}`, { method: 'POST', body: JSON.stringify({ note }) });
    },
    evaluate() {
      return call<{ created: number }>('/fraud-alerts/evaluate', { method: 'POST' });
    },
    settings() {
      return call<FraudAlertThresholds>('/fraud-alerts/settings');
    },
    changeSettings(thresholds) {
      return call<FraudAlertThresholds>('/fraud-alerts/settings', { method: 'PUT', body: JSON.stringify(thresholds) });
    },
  };
}
