/**
 * The sign-up, setup and plan endpoints of the core (F4-01, F4-02, F4-03, ADR 0156), in memory, for the Playwright tests.
 * It keeps the contract the panel relies on: the public sign-up needs a solved challenge (zero bits here, so any nonce
 * solves it) and refuses a taken address with 409; `/setup` and `/plan` are owner only; applying the wizard again bumps
 * the revision instead of adding a second setup. The real provisioning is tested by SignupTest and BusinessSetupTest.
 */
import type { IncomingMessage } from 'node:http';
import type { CoreContext } from './fake-core.ts';

/** An address another business already uses. */
export const TAKEN_SLUG = 'ferreteria-tomada';

type BusinessType = 'hardware' | 'ice_cream' | 'other';

interface Setup {
  businessType: BusinessType;
  modules: string[];
  effectiveModules: string[];
  units: string[];
  categories: string[];
  taxRateBp: number;
  pricesIncludeTax: boolean;
  ticketHeader: string;
  shortcuts: Record<string, string>;
  revision: number;
  appliedAt: string;
}

const DEFAULTS: Record<BusinessType, Omit<Setup, 'revision' | 'appliedAt' | 'effectiveModules' | 'ticketHeader'>> = {
  hardware: {
    businessType: 'hardware',
    modules: ['purchasing', 'invoicing', 'promotions', 'repairs'],
    units: ['piece', 'meter', 'kilogram', 'liter'],
    categories: ['Herramientas', 'Plomería', 'Electricidad'],
    taxRateBp: 1600,
    pricesIncludeTax: true,
    shortcuts: { charge: 'F12', search: 'F3', price_check: 'F5' },
  },
  ice_cream: {
    businessType: 'ice_cream',
    modules: ['recipes', 'promotions', 'invoicing'],
    units: ['piece', 'kilogram', 'liter'],
    categories: ['Helados', 'Paletas', 'Toppings'],
    taxRateBp: 1600,
    pricesIncludeTax: true,
    shortcuts: { charge: 'F12', search: 'F3', modifiers: 'F6' },
  },
  other: {
    businessType: 'other',
    modules: ['invoicing', 'promotions'],
    units: ['piece'],
    categories: ['General'],
    taxRateBp: 1600,
    pricesIncludeTax: true,
    shortcuts: { charge: 'F12', search: 'F3' },
  },
};

/** The modules of the internal plan of the family store: all of them. */
const PLAN_MODULES = ['recipes', 'traceability', 'purchasing', 'invoicing', 'promotions', 'repairs', 'accounting'];

let setup: Setup | null = null;
let signups = 0;

/** Back to a business that never ran the wizard. */
export function resetOnboarding(): void {
  setup = null;
  signups = 0;
}

/** How many businesses the fake created. */
export function onboardingStats(): { signups: number; setupRevision: number | null } {
  return { signups, setupRevision: setup?.revision ?? null };
}

function applySetup(body: { businessType?: string; modules?: string[]; ticketHeader?: string }): Setup | null {
  const type = body.businessType as BusinessType;
  if (!(type in DEFAULTS)) {
    return null;
  }
  const defaults = DEFAULTS[type];
  const modules = body.modules ?? defaults.modules;
  setup = {
    ...defaults,
    modules,
    effectiveModules: modules.filter((module) => PLAN_MODULES.includes(module)),
    ticketHeader: body.ticketHeader?.trim() || 'Tlapalería Torres\nGracias por su compra',
    revision: (setup?.revision ?? 0) + 1,
    appliedAt: '2026-12-26T18:00:00Z',
  };
  return setup;
}

function plan() {
  const unlimited = { branches: null, registers: null, users: null, products: null };
  return {
    plan: 'internal',
    name: 'Interno',
    usage: {
      branches: { used: 2, limit: null, exceeded: false },
      registers: { used: 1, limit: null, exceeded: false },
      users: { used: 3, limit: null, exceeded: false },
      products: { used: 1250, limit: null, exceeded: false },
    },
    modules: PLAN_MODULES,
    catalog: [
      { code: 'free', name: 'Gratis', limits: { branches: 1, registers: 1, users: 3, products: 1000 }, modules: ['recipes', 'traceability', 'purchasing'] },
      { code: 'basic', name: 'Básico', limits: { branches: 1, registers: 3, users: 10, products: 10000 },
        modules: ['recipes', 'traceability', 'purchasing', 'invoicing', 'promotions', 'repairs'] },
      { code: 'pro', name: 'Pro', limits: { ...unlimited, branches: 5, registers: 15, users: 50 }, modules: PLAN_MODULES },
    ],
  };
}

async function signUp(request: IncomingMessage, send: CoreContext['send'], readBody: () => Promise<string>): Promise<void> {
  const body = JSON.parse((await readBody()) || '{}') as { slug?: string; solution?: string };
  if (!/^[0-9a-f-]{36}$/.test(String(request.headers['idempotency-key'] ?? ''))) {
    send(400, { code: 'invalid_request' });
  } else if (!body.solution) {
    send(403, { code: 'challenge_failed' });
  } else if (body.slug === TAKEN_SLUG) {
    send(409, { code: 'slug_taken' });
  } else {
    signups += 1;
    send(201, { tenantId: String(request.headers['idempotency-key']), slug: body.slug, replayed: false });
  }
}

/**
 * Serves `GET /public/signup/challenge`, `POST /public/signup`, `GET|PUT /setup` and `GET /plan`.
 *
 * @param request the request
 * @param url its parsed address
 * @param context the caller's role and how to answer
 * @returns `true` if it handled the request
 */
export async function handleOnboarding(request: IncomingMessage, url: URL, context: CoreContext): Promise<boolean> {
  const path = url.pathname;
  if (path === '/public/signup/challenge' && request.method === 'GET') {
    context.send(200, { challenge: `${Date.now()}.0.e2e.signature`, bits: 0 });
    return true;
  }
  if (path === '/public/signup' && request.method === 'POST') {
    await signUp(request, context.send, context.readBody);
    return true;
  }
  if (path !== '/setup' && path !== '/plan') {
    return false;
  }
  if (context.role !== 'owner') {
    context.send(context.role === null ? 401 : 403, { detail: 'Forbidden' });
  } else if (path === '/plan') {
    context.send(200, plan());
  } else if (request.method === 'GET') {
    context.send(setup ? 200 : 404, setup ?? { code: 'not_found' });
  } else {
    const applied = applySetup(JSON.parse((await context.readBody()) || '{}'));
    context.send(applied ? 200 : 400, applied ?? { code: 'invalid_request' });
  }
  return true;
}
