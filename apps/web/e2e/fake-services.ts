/**
 * A tiny stand-in for the core, the analytics service and Supabase Auth, used only by the Playwright tests.
 *
 * Supabase Auth comes from `fake-supabase.ts` (under `/auth/v1`). This file serves `GET /me` like the core, the
 * catalog endpoints of the core from `fake-core.ts`, the photo reader and the «Análisis» endpoints of the analytics
 * service (`fake-analytics.ts`), the sign-up, setup and plan of a business (`fake-onboarding.ts`), the self-invoice portal and the status page of a repair (`fake-repair-status.ts`).
 * The tests steer it through `POST /__control` and read what happened from `GET /__stats`.
 * The real Supabase Auth is covered by the core's tests and by the manual check in apps/web/README.md.
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { handleAnalytics, handlePricingSettings, resetAnalytics, seedAnalyticsCatalog, type AnalyticsScenario } from './fake-analytics.ts';
import { handleComboDecisions, resetComboDecisions } from './fake-combo-decisions.ts';
import { handleCatalog, resetCatalog, seedIceCream, seedProducts } from './fake-core.ts';
import { handleAccounting, resetAccounting } from './fake-accounting.ts';
import { handleAlerts, resetAlerts } from './fake-alerts.ts';
import { handleBranches, resetBranches } from './fake-branches.ts';
import { handleOnboarding, onboardingStats, resetOnboarding } from './fake-onboarding.ts';
import { handleBusiness, resetBusiness } from './fake-business.ts';
import { handleIntegrations, resetIntegrations } from './fake-integrations.ts';
import { handlePromotions, resetPromotions } from './fake-promotions.ts';
import { handleRepairStatus } from './fake-repair-status.ts';
import { handleRepairFiles, handleRepairs, resetRepairs } from './fake-repairs.ts';
import { handleSelfInvoice, resetSelfInvoice } from './fake-self-invoice.ts';
import { handleStorefront, payWebOrders, resetStorefront } from './fake-storefront.ts';
import { handleSupabase, resetSupabase, supabaseStats, verifySupabaseToken } from './fake-supabase.ts';
import { handleUsers, resetUsers, usersStatsOf } from './fake-users.ts';

const PORT = Number(process.env.FAKE_SERVICES_PORT ?? 4017);
const ORIGIN = `http://127.0.0.1:${PORT}`;
const TENANT_ID = '0192f3a4-7b1c-7e2d-8a3f-5c9d1e2b4a60';

type Persona = 'owner' | 'manager' | 'cashier' | 'norole' | 'notenant';

interface Control {
  persona: Persona;
  /** Lifetime of the access tokens that a refresh returns. */
  accessTtl: number;
  /** Lifetime of the access tokens of a sign-in. */
  loginTtl: number;
  coreStatus: number | null;
  /** What the fake analytics service of the «Análisis» screen answers. */
  analytics: AnalyticsScenario;
}

const defaults = (): Control => ({
  persona: 'owner',
  accessTtl: 300,
  loginTtl: 300,
  coreStatus: null,
  analytics: 'short_history',
});

let control = defaults();
let stats = { pagesRead: 0 };

/** The role the fake core returns in /me, like app_user.role. */
function roleOf(persona: Persona): string | null {
  return persona === 'owner' || persona === 'manager' || persona === 'cashier' ? persona : null;
}

function send(response: ServerResponse, status: number, body?: unknown): void {
  response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  response.end(body === undefined ? undefined : JSON.stringify(body));
}

async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString();
}

/** The role of the caller of a core endpoint, or `null` when its token is not valid. */
async function callerRole(request: IncomingMessage): Promise<string | null> {
  const bearer = request.headers.authorization?.replace(/^Bearer /, '');
  return (await verifySupabaseToken(bearer)) ? (roleOf(control.persona) ?? 'none') : null;
}

async function handleMe(request: IncomingMessage, response: ServerResponse): Promise<void> {
  if (control.coreStatus) {
    return send(response, control.coreStatus);
  }
  const supabase = await verifySupabaseToken(request.headers.authorization?.replace(/^Bearer /, ''));
  if (!supabase) {
    return send(response, 401);
  }
  if (typeof supabase.tenant_id !== 'string') {
    return send(response, 403, { error: 'tenant_required' });
  }
  // Like OwnerMfaFilter in the core (ADR 0118): an owner needs a second factor on every request.
  if (roleOf(control.persona) === 'owner' && supabase.aal !== 'aal2') {
    return send(response, 403, { error: 'mfa_required' });
  }
  return send(response, 200, { subject: supabase.sub, tenantId: supabase.tenant_id, role: roleOf(control.persona) });
}

/** The analytics service of E1-53: owner only, a photo in, two proposed rows out (one clean, one doubtful). */
async function handleCatalogPage(request: IncomingMessage, response: ServerResponse): Promise<void> {
  const role = await callerRole(request);
  if (role === null) {
    return send(response, 401, { detail: 'invalid_token' });
  }
  if (role !== 'owner') {
    return send(response, 403, { detail: 'owner_only' });
  }
  const photo = await readBody(request);
  if (!['image/jpeg', 'image/png', 'application/pdf'].includes(request.headers['content-type'] ?? '') || photo.length === 0) {
    return send(response, 415, { detail: 'photo_type' });
  }
  stats.pagesRead += 1;
  return send(response, 200, {
    model: 'fake',
    vat_statement: 'excludes_vat',
    usage: { input_tokens: 1, output_tokens: 1 },
    rows: [
      {
        supplier_code: 'TB-12',
        description: 'Tubo PVC 1/2 in',
        purchase_unit: 'caja',
        pieces_per_unit: 12,
        cost_e6: '1234500000',
        price_text: '$1,234.50',
        confidence: 'high',
        issues: [],
      },
      {
        supplier_code: 'CD-9',
        description: 'Codo PVC 1/2 in',
        purchase_unit: 'bolsa',
        pieces_per_unit: 25,
        cost_e6: null,
        price_text: null,
        confidence: 'low',
        issues: ['price_unreadable', 'low_confidence'],
      },
    ],
  });
}

const server = createServer(async (request, response) => {
  const url = new URL(request.url ?? '/', ORIGIN);
  try {
    const supabaseIo = {
      send: (status: number, body?: unknown) => send(response, status, body),
      readBody: () => readBody(request),
      userRole: () => roleOf(control.persona),
      tenantId: () => (control.persona === 'notenant' ? null : TENANT_ID),
      loginTtl: () => control.loginTtl,
      accessTtl: () => control.accessTtl,
    };
    if (await handleSupabase(request, url, supabaseIo)) {
      return;
    }
    if (url.pathname === '/me') {
      return await handleMe(request, response);
    }
    if (url.pathname === '/catalog-pages/read' && request.method === 'POST') {
      return await handleCatalogPage(request, response);
    }
    const catalogContext = {
      role: await callerRole(request),
      send: (status: number, body?: unknown) => send(response, status, body),
      readBody: () => readBody(request),
    };
    const usersIo = {
      ...catalogContext,
      sendText: (status: number, body: string) => {
        response.writeHead(status, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' });
        response.end(body);
      },
    };
    if (handleAnalytics(request, url, { ...catalogContext, tenantId: TENANT_ID, scenario: control.analytics })) {
      return;
    }
    if (await handlePricingSettings(request, url, catalogContext)) {
      return;
    }
    if (await handleUsers(request, url, usersIo)) {
      return;
    }
    if (await handleComboDecisions(request, url, catalogContext)) {
      return;
    }
    if (await handlePromotions(request, url, catalogContext)) {
      return;
    }
    if (await handleRepairFiles(request, url, response, () => readBody(request))) {
      return;
    }
    if (handleRepairs(request, url, catalogContext, ORIGIN)) {
      return;
    }
    if (await handleAlerts(request, url, catalogContext)) {
      return;
    }
    const accountingContext = {
      ...catalogContext,
      sendFile: (status: number, contentType: string, fileName: string, body: string) => {
        response.writeHead(status, { 'Content-Type': contentType, 'Content-Disposition': `attachment; filename="${fileName}"` });
        response.end(body);
      },
    };
    if (await handleAccounting(request, url, accountingContext)) {
      return;
    }
    if (await handleOnboarding(request, url, catalogContext)) {
      return;
    }
    if (await handleIntegrations(request, url, catalogContext)) {
      return;
    }
    if (await handleBranches(request, url, catalogContext)) {
      return;
    }
    if (await handleStorefront(request, url, catalogContext)) {
      return;
    }
    if (await handleBusiness(request, url, catalogContext)) {
      return;
    }
    if (await handleCatalog(request, url, catalogContext)) {
      return;
    }
    const portalIo = {
      send: (status: number, body?: unknown) => send(response, status, body),
      sendRaw: (status: number, contentType: string, body: string) => {
        response.writeHead(status, { 'Content-Type': contentType, 'Content-Disposition': 'attachment; filename="factura-e2e"' });
        response.end(body);
      },
      readBody: () => readBody(request),
    };
    if (await handleSelfInvoice(request, url, portalIo)) {
      return;
    }
    if (await handleRepairStatus(request, url, portalIo)) {
      return;
    }
    if (url.pathname === '/__control' && request.method === 'POST') {
      const { reset, seed, supabaseFactor, analyticsCatalog, iceCreamCatalog, payWebOrders: paid, ...patch } = JSON.parse(await readBody(request)) as Partial<Control> & {
        /** Pays every web order awaiting payment, so each becomes a sale (F3-06). */
        payWebOrders?: boolean;
        /** Puts the products of the fake analysis in the catalog, so the screen names them. */
        analyticsCatalog?: boolean;
        /** Puts a waffle and its ingredients in the catalog, for the recipe editor (F4-13, F4-14). */
        iceCreamCatalog?: boolean;
        reset?: boolean;
        seed?: { count: number; prefix: string; price: string };
        /** Gives the Supabase test account a verified TOTP factor. */
        supabaseFactor?: boolean;
      };
      control = reset ? defaults() : { ...control, ...patch };
      if (reset) {
        stats = { pagesRead: 0 };
        resetCatalog();
        resetPromotions();
        resetAlerts();
        resetRepairs();
        resetAccounting();
        resetBranches();
        resetOnboarding();
        resetStorefront();
        resetBusiness();
        resetIntegrations();
        resetSelfInvoice();
        resetSupabase();
        resetUsers();
        resetAnalytics();
        resetComboDecisions();
      }
      if (paid) {
        payWebOrders();
      }
      if (supabaseFactor) {
        resetSupabase(true);
      }
      if (analyticsCatalog) {
        seedAnalyticsCatalog();
      }
      if (iceCreamCatalog) {
        seedIceCream();
      }
      if (seed) {
        seedProducts(seed.count, seed.prefix, seed.price);
      }
      return send(response, 200, control);
    }
    if (url.pathname === '/__stats') {
      return send(response, 200, { ...stats, supabase: supabaseStats(), users: usersStatsOf(), onboarding: onboardingStats() });
    }
    return send(response, 404);
  } catch (error) {
    console.error(error);
    return send(response, 500);
  }
});

server.listen(PORT, '127.0.0.1', () => console.log(`Fake services on ${ORIGIN}`));
