/**
 * The fraud alert endpoints of the core (`/fraud-alerts`, F4-09), in memory, for the Playwright tests. It keeps the
 * contract the panel relies on: only the owner, a review is final (409 the second time), the status filter, and the
 * thresholds with their bounds. The rules themselves are the core's own, tested by FraudAlertRulesTest.
 */
import type { CoreContext } from './fake-core.ts';
import type { IncomingMessage } from 'node:http';

const DEFAULT_THRESHOLDS = {
  returnSpikeEnabled: true,
  returnSpikeMinCount: 3,
  returnSpikeMultiplierPct: 300,
  cutShortageEnabled: true,
  cutShortageMinCents: 5000,
  cutShortageMinCount: 3,
  priceDropEnabled: true,
  priceDropMinPct: 30,
  offHoursEnabled: true,
  offHoursMaxShareBp: 100,
  dailyCap: 10,
  emailEnabled: true,
};

/** The product of the seeded price drop, so a test can follow its link. */
export const DROPPED_PRODUCT_ID = '0192f3a4-7b1c-7e2d-8a3f-5c9d1e2b4aaa';

interface StoredAlert {
  id: string;
  rule: string;
  userId: string | null;
  userName: string | null;
  summary: string;
  explanation: string;
  evidence: Record<string, unknown>;
  businessDate: string;
  detectedAt: string;
  status: string;
  resolvedBy: string | null;
  resolvedAt: string | null;
  resolutionNote: string | null;
  emailed: boolean;
}

const alerts = new Map<string, StoredAlert>();
let thresholds = { ...DEFAULT_THRESHOLDS };
let pendingFindings: StoredAlert[] = findings();

function findings(): StoredAlert[] {
  const base = { userId: '0192f3a4-7b1c-7e2d-8a3f-5c9d1e2b4ab1', userName: 'Ana', businessDate: '2026-12-20', status: 'open',
    resolvedBy: null, resolvedAt: null, resolutionNote: null, emailed: true };
  return [
    {
      ...base,
      id: '0192f3a4-7b1c-7e2d-8a3f-5c9d1e2b4a11',
      rule: 'return_spike',
      summary: 'Ana registró 4 devoluciones en 7 días',
      explanation: 'Ana registró 4 devoluciones en los últimos 7 días, por $1,000.00 en total. En las 8 semanas anteriores registró 1 (unas 0.1 por semana).',
      evidence: { numbers: { recent: 4 }, items: [
        { kind: 'return', id: '0192f3a4-7b1c-7e2d-8a3f-5c9d1e2b4ac1', at: '2026-12-19T18:00:00Z', amountCents: 25000, label: 'Devolución de la venta folio 31: No le quedó', productId: null },
      ] },
      detectedAt: '2026-12-20T18:00:00Z',
    },
    {
      ...base,
      id: '0192f3a4-7b1c-7e2d-8a3f-5c9d1e2b4a12',
      rule: 'price_drop',
      summary: 'Ana bajó 90% el precio de Martillo',
      explanation: 'Ana bajó el precio de Martillo de $100.00 a $10.00 (90% menos), y lo autorizó Mario, no el dueño.',
      evidence: { numbers: { dropPct: 90 }, items: [
        { kind: 'price_change', id: '0192f3a4-7b1c-7e2d-8a3f-5c9d1e2b4ac2', at: '2026-12-20T16:00:00Z', amountCents: null, label: 'Martillo: de $100.00 a $10.00', productId: DROPPED_PRODUCT_ID },
      ] },
      detectedAt: '2026-12-20T17:00:00Z',
    },
  ];
}

/** Forgets every alert and threshold; the next «Revisar ahora» finds the two seeded findings. */
export function resetAlerts(): void {
  alerts.clear();
  thresholds = { ...DEFAULT_THRESHOLDS };
  pendingFindings = findings();
}

function inRange(body: Record<string, unknown>): boolean {
  const cap = body.dailyCap;
  return typeof cap === 'number' && Number.isInteger(cap) && cap >= 1 && cap <= 100;
}

async function review(request: IncomingMessage, context: CoreContext, id: string, action: string): Promise<void> {
  const alert = alerts.get(id);
  if (!alert) {
    context.send(404, { code: 'not_found' });
    return;
  }
  if (alert.status !== 'open') {
    context.send(409, { code: 'already_reviewed' });
    return;
  }
  const { note } = JSON.parse((await context.readBody()) || '{}') as { note?: string | null };
  alert.status = action === 'dismiss' ? 'dismissed' : 'acknowledged';
  alert.resolvedAt = new Date().toISOString();
  alert.resolutionNote = note ?? null;
  context.send(200, alert);
  void request;
}

/**
 * Serves `/fraud-alerts`, `/fraud-alerts/{id}`, its reviews, `/fraud-alerts/evaluate` and `/fraud-alerts/settings`.
 *
 * @returns `true` if it handled the request.
 */
export async function handleAlerts(request: IncomingMessage, url: URL, context: CoreContext): Promise<boolean> {
  if (url.pathname !== '/fraud-alerts' && !url.pathname.startsWith('/fraud-alerts/')) {
    return false;
  }
  if (context.role === null) {
    context.send(401);
    return true;
  }
  if (context.role !== 'owner') {
    context.send(403, { detail: 'Forbidden' });
    return true;
  }
  const reviewed = /^\/fraud-alerts\/([0-9a-f-]{36})\/(acknowledge|dismiss)$/.exec(url.pathname);
  const one = /^\/fraud-alerts\/([0-9a-f-]{36})$/.exec(url.pathname);
  if (url.pathname === '/fraud-alerts' && request.method === 'GET') {
    const status = url.searchParams.get('status');
    const listed = [...alerts.values()].filter((alert) => !status || alert.status === status);
    context.send(200, listed.sort((a, b) => b.detectedAt.localeCompare(a.detectedAt)));
  } else if (url.pathname === '/fraud-alerts/evaluate' && request.method === 'POST') {
    pendingFindings.forEach((alert) => alerts.set(alert.id, alert));
    context.send(200, { created: pendingFindings.length });
    pendingFindings = [];
  } else if (url.pathname === '/fraud-alerts/settings' && request.method === 'GET') {
    context.send(200, thresholds);
  } else if (url.pathname === '/fraud-alerts/settings' && request.method === 'PUT') {
    const body = JSON.parse(await context.readBody()) as Record<string, unknown>;
    if (!inRange(body)) {
      context.send(422, { code: 'invalid_request' });
    } else {
      thresholds = body as typeof thresholds;
      context.send(200, thresholds);
    }
  } else if (reviewed && request.method === 'POST') {
    await review(request, context, reviewed[1] ?? '', reviewed[2] ?? '');
  } else if (one && request.method === 'GET') {
    const alert = alerts.get(one[1] ?? '');
    context.send(alert ? 200 : 404, alert ?? { code: 'not_found' });
  } else {
    context.send(404);
  }
  return true;
}
