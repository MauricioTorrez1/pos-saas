import { describe, expect, it } from 'vitest';
import type { PanelConfig } from '../config';
import {
  evidenceItems,
  failureOf,
  failureText,
  formatCents,
  formatMoment,
  itemHref,
  parseStatusFilter,
  readThresholdsForm,
  ruleLabel,
  statusLabel,
} from './alerts';
import { createAlertsApi, type EvidenceItem, type FraudAlert } from './alerts-api';

const ALERT_ID = '0192f3a4-7b1c-7e2d-8a3f-5c9d1e2b4a10';
const PRODUCT_ID = '0192f3a4-7b1c-7e2d-8a3f-5c9d1e2b4a01';

function item(patch: Partial<EvidenceItem>): EvidenceItem {
  return { kind: 'sale', id: '0192f3a4-7b1c-7e2d-8a3f-5c9d1e2b4a20', at: '2026-12-20T09:00:00Z', amountCents: 15_000, label: 'Venta folio 7', productId: null, ...patch };
}

function thresholdsForm(patch: Record<string, string | null> = {}): FormData {
  const values: Record<string, string | null> = {
    returnSpikeEnabled: 'on',
    cutShortageEnabled: 'on',
    priceDropEnabled: null,
    offHoursEnabled: 'on',
    emailEnabled: 'on',
    returnSpikeMinCount: '3',
    returnSpikeMultiplierPct: '300',
    cutShortageMinCents: '50',
    cutShortageMinCount: '3',
    priceDropMinPct: '30',
    offHoursMaxShareBp: '100',
    dailyCap: '10',
    ...patch,
  };
  const form = new FormData();
  Object.entries(values).forEach(([name, value]) => value !== null && form.set(name, value));
  return form;
}

describe('alert words', () => {
  it('names every rule and status in plain Spanish', () => {
    expect(ruleLabel('return_spike')).toBe('Devoluciones fuera de lo normal');
    expect(ruleLabel('cut_shortage')).toBe('Faltantes repetidos en el corte');
    expect(ruleLabel('price_drop')).toBe('Bajada fuerte de precio');
    expect(ruleLabel('off_hours')).toBe('Movimientos a deshoras');
    expect(ruleLabel('later_rule')).toBe('later_rule');
    expect(statusLabel('open')).toBe('Por revisar');
    expect(statusLabel('dismissed')).toBe('Descartadas');
  });

  it('formats pesos and moments in Mexico City', () => {
    expect(formatCents(124_050)).toBe('$1,240.50');
    expect(formatCents(-5)).toBe('-$0.05');
    expect(formatMoment('2026-12-20T09:00:00Z')).toContain('03:00');
    expect(formatMoment('2026-12-20T09:00:00Z')).toContain('20/12/2026');
  });

  it('reads only known status filters', () => {
    expect(parseStatusFilter('open')).toBe('open');
    expect(parseStatusFilter(['acknowledged', 'open'])).toBe('acknowledged');
    expect(parseStatusFilter('all')).toBeNull();
    expect(parseStatusFilter(undefined)).toBeNull();
  });

  it('explains each failure', () => {
    expect(failureOf(403)).toBe('forbidden');
    expect(failureOf(404)).toBe('not_found');
    expect(failureOf(409)).toBe('already_reviewed');
    expect(failureOf(0)).toBe('unavailable');
    expect(failureOf(422)).toBe('unknown');
    expect(failureText('already_reviewed')).toBe('Esta alerta ya estaba revisada. No cambió nada.');
    expect(failureText('<script>')).toBe('Algo salió mal. No cambió nada; inténtalo de nuevo.');
  });
});

describe('records of an alert', () => {
  it('links a price change to its product and the rest to their row in the alert', () => {
    expect(itemHref(ALERT_ID, item({ kind: 'price_change', productId: PRODUCT_ID }))).toBe(`/catalog/${PRODUCT_ID}`);
    expect(itemHref(ALERT_ID, item({}))).toBe(`/alerts/${ALERT_ID}#item-0192f3a4-7b1c-7e2d-8a3f-5c9d1e2b4a20`);
  });

  it('tolerates evidence without records', () => {
    expect(evidenceItems({ evidence: {} } as FraudAlert)).toEqual([]);
    expect(evidenceItems({ evidence: { items: [item({})] } } as FraudAlert)).toHaveLength(1);
  });
});

describe('thresholds form', () => {
  it('reads switches and numbers, and turns pesos into cents', () => {
    const read = readThresholdsForm(thresholdsForm());
    expect(read).toEqual({
      ok: true,
      thresholds: {
        returnSpikeEnabled: true,
        cutShortageEnabled: true,
        priceDropEnabled: false,
        offHoursEnabled: true,
        emailEnabled: true,
        returnSpikeMinCount: 3,
        returnSpikeMultiplierPct: 300,
        cutShortageMinCents: 5_000,
        cutShortageMinCount: 3,
        priceDropMinPct: 30,
        offHoursMaxShareBp: 100,
        dailyCap: 10,
      },
    });
  });

  it('refuses a number out of range, a fraction or an empty field', () => {
    expect(readThresholdsForm(thresholdsForm({ dailyCap: '0' }))).toMatchObject({ ok: false, field: 'dailyCap' });
    expect(readThresholdsForm(thresholdsForm({ priceDropMinPct: '12.5' }))).toMatchObject({ ok: false, field: 'priceDropMinPct' });
    expect(readThresholdsForm(thresholdsForm({ cutShortageMinCount: '' }))).toMatchObject({ ok: false, field: 'cutShortageMinCount' });
  });
});

describe('createAlertsApi', () => {
  it('calls the endpoints of the core with the token', async () => {
    const calls: { url: string; method: string; body: unknown; auth: string | null }[] = [];
    const fetcher = (async (url: URL, init: RequestInit) => {
      const headers = new Headers(init.headers);
      calls.push({ url: url.toString(), method: init.method ?? 'GET', body: init.body ? JSON.parse(String(init.body)) : null, auth: headers.get('Authorization') });
      return Response.json({});
    }) as typeof fetch;
    const api = createAlertsApi({ coreApiUrl: new URL('http://core.test') } as PanelConfig, 'token', fetcher);
    await api.list(null);
    await api.list('open');
    await api.get(ALERT_ID);
    await api.review(ALERT_ID, 'dismiss', 'Era una oferta');
    await api.evaluate();
    await api.settings();
    expect(calls.map(({ method, url }) => `${method} ${url}`)).toEqual([
      'GET http://core.test/fraud-alerts',
      'GET http://core.test/fraud-alerts?status=open',
      `GET http://core.test/fraud-alerts/${ALERT_ID}`,
      `POST http://core.test/fraud-alerts/${ALERT_ID}/dismiss`,
      'POST http://core.test/fraud-alerts/evaluate',
      'GET http://core.test/fraud-alerts/settings',
    ]);
    expect(calls[3]?.body).toEqual({ note: 'Era una oferta' });
    expect(calls.every((call) => call.auth === 'Bearer token')).toBe(true);
  });
});
