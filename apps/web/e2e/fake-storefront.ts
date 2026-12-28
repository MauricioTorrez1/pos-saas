/**
 * The storefront endpoints of the core (ADR 0155), in memory, for the Playwright tests: the public read model
 * (`/public/storefronts/...`, no token) and the owner's side (`/storefront/...`, only the owner, 403 otherwise). The
 * stock state of each product is fixed here; the margin math is the core's own, tested by StorefrontApiTest.
 */
import type { IncomingMessage } from 'node:http';
import type { CoreContext } from './fake-core.ts';

export const STOREFRONT_SLUG = 'tlapaleria-e2e';
export const HAMMER_ID = '0192f3a4-7b1c-7e2d-8a3f-5c9d1e2b4c01';
export const WIRE_ID = '0192f3a4-7b1c-7e2d-8a3f-5c9d1e2b4c02';
export const SCREW_ID = '0192f3a4-7b1c-7e2d-8a3f-5c9d1e2b4c03';
/** A slug another business already has. */
export const TAKEN_SLUG = 'ferreteria-ajena';

interface Settings {
  slug: string | null;
  displayName: string | null;
  description: string | null;
  enabled: boolean;
  safetyMarginMilli: number;
  lowStockMilli: number;
}

interface StoredProduct {
  id: string;
  name: string;
  unit: string;
  unitPriceE4: number;
  availability: 'in_stock' | 'low_stock' | 'out_of_stock';
  published: boolean;
  category: string | null;
  description: string | null;
  imageUrl: string | null;
  safetyMarginMilli: number | null;
}

let settings: Settings = initialSettings();
let products: StoredProduct[] = initialProducts();
let orderSettings: OrderSettings = initialOrderSettings();
let orders: StoredOrder[] = [];
/** What the web may still offer of each product before any order (the core computes it from the ledger). */
const OFFERABLE_MILLI: Record<string, number> = { [HAMMER_ID]: 3000, [WIRE_ID]: 0, [SCREW_ID]: 500_000 };

interface OrderSettings {
  reservationMinutes: number;
  pickupEnabled: boolean;
  deliveryEnabled: boolean;
  deliveryFeeCents: number;
  deliveryArea: string | null;
}

interface StoredOrder {
  id: string;
  key: string;
  status: 'awaiting_payment' | 'paid' | 'expired' | 'cancelled';
  fulfilment: 'pickup' | 'delivery';
  contactName: string;
  contactPhone: string;
  contactEmail: string | null;
  deliveryAddress: string | null;
  notes: string | null;
  lines: { productId: string; name: string; unit: string; unitPriceE4: number; quantityMilli: number; lineTotalCents: number }[];
  subtotalCents: number;
  deliveryFeeCents: number;
  placedAt: string;
  expiresAt: string;
  /** The folio of its sale once paid (F3-06), as the register of the online shop numbers them. */
  saleFolio?: number;
}

function initialOrderSettings(): OrderSettings {
  return { reservationMinutes: 30, pickupEnabled: true, deliveryEnabled: true, deliveryFeeCents: 5000, deliveryArea: 'Centro' };
}

function initialSettings(): Settings {
  return {
    slug: STOREFRONT_SLUG,
    displayName: 'Tlapalería E2E',
    description: 'Herramienta y material eléctrico en el centro.',
    enabled: true,
    safetyMarginMilli: 2000,
    lowStockMilli: 3000,
  };
}

function initialProducts(): StoredProduct[] {
  return [
    { id: HAMMER_ID, name: 'Martillo de uña', unit: 'piece', unitPriceE4: 1_890_000, availability: 'low_stock', published: true,
      category: 'Herramienta', description: 'Martillo de acero forjado con mango de fibra.', imageUrl: null, safetyMarginMilli: null },
    { id: WIRE_ID, name: 'Cable calibre 12', unit: 'meter', unitPriceE4: 185_000, availability: 'out_of_stock', published: true,
      category: 'Eléctrico', description: null, imageUrl: null, safetyMarginMilli: 95_000 },
    { id: SCREW_ID, name: 'Tornillo para madera', unit: 'piece', unitPriceE4: 1_530, availability: 'in_stock', published: false,
      category: null, description: null, imageUrl: null, safetyMarginMilli: null },
  ];
}

/** Back to the seeded storefront. */
export function resetStorefront(): void {
  settings = initialSettings();
  products = initialProducts();
  orderSettings = initialOrderSettings();
  orders = [];
}

const UPDATED_AT = '2026-12-26T12:00:00Z';

function publicView(product: StoredProduct, withDescription: boolean) {
  return {
    id: product.id,
    name: product.name,
    unit: product.unit,
    unitPriceE4: product.unitPriceE4,
    category: product.category,
    imageUrl: product.imageUrl,
    description: withDescription ? product.description : null,
    availability: product.availability,
    updatedAt: UPDATED_AT,
  };
}

function plain(text: string): string {
  return text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

function handlePublic(url: URL, context: CoreContext): boolean {
  if (url.pathname === '/public/storefronts') {
    context.send(200, settings.enabled && settings.slug ? [{ slug: settings.slug, updatedAt: UPDATED_AT }] : []);
    return true;
  }
  const match = /^\/public\/storefronts\/([^/]+)(\/products(?:\/([^/]+))?|\/sitemap)?$/.exec(url.pathname);
  if (!match) {
    return false;
  }
  const [, slug, rest, productId] = match;
  if (!settings.enabled || slug !== settings.slug) {
    context.send(404, { code: 'storefront_not_found' });
    return true;
  }
  const visible = products.filter((product) => product.published).sort((a, b) => a.name.localeCompare(b.name));
  if (!rest) {
    const categories = [...new Set(visible.map((product) => product.category).filter((name): name is string => name !== null))]
      .sort()
      .map((name) => ({ name, productCount: visible.filter((product) => product.category === name).length }));
    context.send(200, { slug, name: settings.displayName, description: settings.description, categories, productCount: visible.length, updatedAt: UPDATED_AT });
  } else if (rest === '/sitemap') {
    context.send(200, visible.map((product) => ({ id: product.id, updatedAt: UPDATED_AT })));
  } else if (productId) {
    const product = visible.find((candidate) => candidate.id === productId);
    context.send(product ? 200 : 404, product ? publicView(product, true) : { code: 'product_not_found' });
  } else {
    const query = url.searchParams.get('query');
    const category = url.searchParams.get('category');
    const items = visible
      .filter((product) => !query || plain(product.name).includes(plain(query)))
      .filter((product) => !category || product.category === category);
    context.send(200, { items: items.map((product) => publicView(product, false)), page: 1, pageSize: 24, totalItems: items.length });
  }
  return true;
}

async function handleOwner(request: IncomingMessage, url: URL, context: CoreContext): Promise<boolean> {
  if (!url.pathname.startsWith('/storefront/')) {
    return false;
  }
  if (context.role === null) {
    context.send(401);
    return true;
  }
  if (context.role !== 'owner') {
    context.send(403, { code: 'forbidden' });
    return true;
  }
  if (url.pathname === '/storefront/settings') {
    if (request.method === 'PUT') {
      const body = JSON.parse(await context.readBody()) as Settings;
      if (body.slug === TAKEN_SLUG) {
        context.send(409, { code: 'slug_taken' });
        return true;
      }
      settings = body;
    }
    context.send(200, settings);
    return true;
  }
  if (url.pathname === '/storefront/products' && request.method === 'GET') {
    const query = url.searchParams.get('query');
    const onlyPublished = url.searchParams.get('published') === 'true';
    context.send(
      200,
      products
        .filter((product) => !query || plain(product.name).includes(plain(query)))
        .filter((product) => !onlyPublished || product.published)
        .map(({ availability: _hidden, ...product }) => ({ ...product, active: true })),
    );
    return true;
  }
  const match = /^\/storefront\/products\/([^/]+)$/.exec(url.pathname);
  const product = match ? products.find((candidate) => candidate.id === match[1]) : undefined;
  if (!product) {
    context.send(404, { code: 'product_not_found' });
    return true;
  }
  if (request.method === 'PUT') {
    const body = JSON.parse(await context.readBody()) as Pick<StoredProduct, 'category' | 'description' | 'imageUrl' | 'safetyMarginMilli'>;
    Object.assign(product, body, { published: true });
    context.send(200, body);
  } else if (request.method === 'DELETE') {
    product.published = false;
    context.send(204);
  } else {
    context.send(405);
  }
  return true;
}

function reserved(productId: string): number {
  return orders
    .filter((order) => order.status === 'awaiting_payment' || order.status === 'paid')
    .flatMap((order) => order.lines)
    .filter((line) => line.productId === productId)
    .reduce((sum, line) => sum + line.quantityMilli, 0);
}

function publicOrder(order: StoredOrder) {
  return {
    id: order.id,
    status: order.status,
    fulfilment: order.fulfilment,
    contactName: order.contactName,
    lines: order.lines,
    subtotalCents: order.subtotalCents,
    deliveryFeeCents: order.deliveryFeeCents,
    totalCents: order.subtotalCents + order.deliveryFeeCents,
    placedAt: order.placedAt,
    expiresAt: order.expiresAt,
    paymentUrl: null,
  };
}

function summary(order: StoredOrder) {
  return {
    id: order.id,
    status: order.status,
    fulfilment: order.fulfilment,
    contactName: order.contactName,
    contactPhone: order.contactPhone,
    totalCents: order.subtotalCents + order.deliveryFeeCents,
    lineCount: order.lines.length,
    placedAt: order.placedAt,
    expiresAt: order.expiresAt,
  };
}

function detail(order: StoredOrder) {
  const closed = order.status === 'expired' || order.status === 'cancelled';
  return {
    summary: summary(order),
    contactEmail: order.contactEmail,
    deliveryAddress: order.deliveryAddress,
    notes: order.notes,
    lines: order.lines,
    reservations: order.lines.map((line, index) => ({
      id: `${order.id.slice(0, -2)}${String(index).padStart(2, '0')}`,
      productId: line.productId,
      productName: line.name,
      quantityMilli: line.quantityMilli,
      expiresAt: order.expiresAt,
      state: closed || order.saleFolio ? 'released' : 'active',
      releaseReason: closed ? order.status : order.saleFolio ? 'fulfilled' : null,
      releasedAt: closed || order.saleFolio ? order.expiresAt : null,
    })),
    subtotalCents: order.subtotalCents,
    deliveryFeeCents: order.deliveryFeeCents,
    paymentProvider: 'fake',
    paymentReference: `fake_${order.id}`,
    paidAt: order.status === 'paid' ? order.placedAt : null,
    closedAt: null,
    sale: order.saleFolio
      ? { id: order.id, registerCode: 'WEB', folio: order.saleFolio, businessDate: order.placedAt.slice(0, 10), totalCents: order.subtotalCents }
      : null,
  };
}

/** The sale of a paid order with its VAT per line at 16%, split as the register does. */
function sale(order: StoredOrder & { saleFolio: number }) {
  const lines = order.lines.map((line) => {
    const subtotalCents = Math.round((line.lineTotalCents * 10_000) / 11_600);
    return {
      productName: line.name,
      unit: line.unit,
      quantityMilli: line.quantityMilli,
      unitPriceE4: line.unitPriceE4,
      taxFactor: 'rate',
      taxRateBp: 1600,
      subtotalCents,
      taxCents: line.lineTotalCents - subtotalCents,
      lineTotalCents: line.lineTotalCents,
    };
  });
  const subtotalCents = lines.reduce((sum, line) => sum + line.subtotalCents, 0);
  return {
    id: order.id,
    registerCode: 'WEB',
    folio: order.saleFolio,
    businessDate: order.placedAt.slice(0, 10),
    subtotalCents,
    taxCents: order.subtotalCents - subtotalCents,
    totalCents: order.subtotalCents,
    lines,
    payments: [{ method: 'web', amountCents: order.subtotalCents, reference: `fake_${order.id}` }],
  };
}

/** Pays every order awaiting payment, and each becomes a sale of the online shop (F3-06, ADR 0165). */
export function payWebOrders(): void {
  for (const order of orders.filter((candidate) => candidate.status === 'awaiting_payment')) {
    order.status = 'paid';
    order.saleFolio = orders.filter((candidate) => candidate.saleFolio).length + 1;
  }
}

/** Line amount with the rounding of ADR 0011: e4 × milli / 100,000, half up. */
function lineCents(unitPriceE4: number, quantityMilli: number): number {
  return Number((BigInt(unitPriceE4) * BigInt(quantityMilli) + 50_000n) / 100_000n);
}

async function placeOrder(request: IncomingMessage, context: CoreContext): Promise<void> {
  const key = String(request.headers['idempotency-key'] ?? '');
  const body = JSON.parse(await context.readBody()) as {
    lines: { productId: string; quantityMilli: number }[];
    fulfilment: 'pickup' | 'delivery';
    contactName: string;
    contactPhone: string;
    contactEmail: string | null;
    deliveryAddress: string | null;
    notes: string | null;
    challenge?: string;
    solution?: string;
  };
  const replay = orders.find((order) => order.key === key);
  if (replay) {
    context.send(200, publicOrder(replay));
    return;
  }
  if (body.challenge !== 'e2e-challenge' || !body.solution) {
    context.send(403, { code: 'challenge_failed' });
    return;
  }
  const offered = products.filter((product) => product.published);
  const missing = body.lines.filter((line) => !offered.some((product) => product.id === line.productId)).map((line) => line.productId);
  if (missing.length > 0) {
    context.send(409, { code: 'product_unavailable', productIds: missing });
    return;
  }
  const short = body.lines
    .filter((line) => line.quantityMilli > (OFFERABLE_MILLI[line.productId] ?? 0) - reserved(line.productId))
    .map((line) => line.productId);
  if (short.length > 0) {
    context.send(409, { code: 'insufficient_stock', productIds: short });
    return;
  }
  const lines = body.lines.map((line) => {
    const product = offered.find((candidate) => candidate.id === line.productId)!;
    return {
      productId: product.id,
      name: product.name,
      unit: product.unit,
      unitPriceE4: product.unitPriceE4,
      quantityMilli: line.quantityMilli,
      lineTotalCents: lineCents(product.unitPriceE4, line.quantityMilli),
    };
  });
  const placedAt = new Date();
  const order: StoredOrder = {
    id: `0192f3a4-7b1c-7e2d-8a3f-${String(orders.length + 1).padStart(12, '0')}`,
    key,
    status: 'awaiting_payment',
    fulfilment: body.fulfilment,
    contactName: body.contactName,
    contactPhone: body.contactPhone,
    contactEmail: body.contactEmail,
    deliveryAddress: body.deliveryAddress,
    notes: body.notes,
    lines,
    subtotalCents: lines.reduce((sum, line) => sum + line.lineTotalCents, 0),
    deliveryFeeCents: body.fulfilment === 'delivery' ? orderSettings.deliveryFeeCents : 0,
    placedAt: placedAt.toISOString(),
    expiresAt: new Date(placedAt.getTime() + orderSettings.reservationMinutes * 60_000).toISOString(),
  };
  orders.push(order);
  context.send(201, publicOrder(order));
}

/** The checkout (public) and the owner's web orders (ADR 0162). */
async function handleOrders(request: IncomingMessage, url: URL, context: CoreContext): Promise<boolean> {
  const open = /^\/public\/storefronts\/([^/]+)\/(checkout|orders)(?:\/([^/]+))?$/.exec(url.pathname);
  if (open) {
    const [, slug, what, rest] = open;
    if (!settings.enabled || slug !== settings.slug) {
      context.send(404, { code: 'storefront_not_found' });
    } else if (what === 'checkout') {
      const { pickupEnabled, deliveryEnabled, deliveryFeeCents, deliveryArea, reservationMinutes } = orderSettings;
      context.send(200, { pickupEnabled, deliveryEnabled, deliveryFeeCents, deliveryArea, reservationMinutes });
    } else if (rest === 'challenge') {
      context.send(200, { challenge: 'e2e-challenge', bits: 1 });
    } else if (rest && request.method === 'GET') {
      const order = orders.find((candidate) => candidate.id === rest);
      context.send(order ? 200 : 404, order ? publicOrder(order) : { code: 'order_not_found' });
    } else if (!rest && request.method === 'POST') {
      await placeOrder(request, context);
    } else {
      context.send(405);
    }
    return true;
  }
  if (!url.pathname.startsWith('/storefront/order')) {
    return false;
  }
  if (context.role !== 'owner') {
    context.send(context.role === null ? 401 : 403, { code: 'forbidden' });
    return true;
  }
  if (url.pathname === '/storefront/order-settings') {
    if (request.method === 'PUT') {
      orderSettings = JSON.parse(await context.readBody()) as OrderSettings;
    }
    context.send(200, orderSettings);
    return true;
  }
  if (url.pathname === '/storefront/orders') {
    const status = url.searchParams.get('status');
    context.send(200, [...orders].reverse().filter((order) => !status || order.status === status).map(summary));
    return true;
  }
  const owned = /^\/storefront\/orders\/([^/]+)(\/cancel|\/sale)?$/.exec(url.pathname);
  const order = owned ? orders.find((candidate) => candidate.id === owned[1]) : undefined;
  if (!order) {
    context.send(404, { code: 'order_not_found' });
  } else if (owned?.[2] === '/sale') {
    context.send(order.saleFolio ? 200 : 404, order.saleFolio ? sale({ ...order, saleFolio: order.saleFolio }) : { code: 'order_not_found' });
  } else if (owned?.[2] && request.method === 'POST') {
    if (order.status !== 'awaiting_payment') {
      context.send(409, { code: 'order_closed' });
    } else {
      order.status = 'cancelled';
      context.send(200, detail(order));
    }
  } else {
    context.send(200, detail(order));
  }
  return true;
}

/**
 * Answers a request if it is one of the storefront endpoints.
 *
 * @param request the request
 * @param url its parsed address
 * @param context the caller's role and how to answer
 * @returns whether it answered
 */
export async function handleStorefront(request: IncomingMessage, url: URL, context: CoreContext): Promise<boolean> {
  if (await handleOrders(request, url, context)) {
    return true;
  }
  if (request.method === 'GET' && handlePublic(url, context)) {
    return true;
  }
  return handleOwner(request, url, context);
}
