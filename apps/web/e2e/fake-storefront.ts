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

/**
 * Answers a request if it is one of the storefront endpoints.
 *
 * @param request the request
 * @param url its parsed address
 * @param context the caller's role and how to answer
 * @returns whether it answered
 */
export async function handleStorefront(request: IncomingMessage, url: URL, context: CoreContext): Promise<boolean> {
  if (request.method === 'GET' && handlePublic(url, context)) {
    return true;
  }
  return handleOwner(request, url, context);
}
