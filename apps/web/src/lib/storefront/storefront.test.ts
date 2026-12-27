import { describe, expect, it } from 'vitest';
import {
  availabilityLabel,
  isProductId,
  isStorefrontSlug,
  jsonLdText,
  listPath,
  perUnitLabel,
  productJsonLd,
  readListQuery,
  schemaPrice,
  sitemapUrls,
  storeJsonLd,
  type StorefrontProduct,
} from './storefront';
import { createPublicStorefrontApi } from './storefront-api';
import {
  isAcceptableImageUrl,
  milliToUnitsText,
  parseUnitsToMilli,
  readPublicationForm,
  readSettingsForm,
  storefrontFailureOf,
  storefrontFailureText,
} from './storefront-form';

const BASE = new URL('https://panel.example.com');
const HAMMER: StorefrontProduct = {
  id: '01900000-0000-7000-8000-000000000001',
  name: 'Martillo de uña',
  unit: 'piece',
  unitPriceE4: 1_890_000,
  category: 'Herramienta',
  imageUrl: 'https://cdn.example.com/martillo.jpg',
  description: 'Acero forjado.',
  availability: 'low_stock',
  updatedAt: '2026-12-26T12:00:00Z',
};

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) {
    data.set(name, value);
  }
  return data;
}

describe('storefront addresses', () => {
  it('accepts only the slugs the core accepts', () => {
    expect(isStorefrontSlug('tlapaleria-torres')).toBe(true);
    for (const slug of ['ab', '-x-y', 'x-y-', 'a--b', 'Tienda', 'tienda torres', '../x', 'a'.repeat(41)]) {
      expect(isStorefrontSlug(slug), slug).toBe(false);
    }
    expect(isProductId(HAMMER.id)).toBe(true);
    expect(isProductId('not-a-uuid')).toBe(false);
  });

  it('reads the list query with the limits of the core', () => {
    expect(readListQuery({ q: '  martillo ', categoria: ['Herramienta', 'x'], pagina: '3' })).toEqual({
      query: 'martillo',
      category: 'Herramienta',
      page: 3,
    });
    expect(readListQuery({ pagina: '9999' }).page).toBe(100);
    expect(readListQuery({ pagina: 'abc', q: '   ' })).toEqual({ query: null, category: null, page: 1 });
  });

  it('builds the canonical list without filters and keeps the filters otherwise', () => {
    expect(listPath('tienda', { query: null, category: null, page: 1 })).toBe('/tienda/tienda');
    expect(listPath('tienda', { query: 'clavo', category: 'Eléctrico', page: 2 })).toBe(
      '/tienda/tienda?q=clavo&categoria=El%C3%A9ctrico&pagina=2',
    );
  });

  it('lists every storefront and product in the sitemap, capped by the protocol', () => {
    const urls = sitemapUrls(BASE, [
      { entry: { slug: 'tienda', updatedAt: '2026-12-01T00:00:00Z' }, products: [{ id: HAMMER.id, updatedAt: HAMMER.updatedAt }] },
    ]);
    expect(urls).toEqual([
      { url: 'https://panel.example.com/tienda/tienda', lastModified: '2026-12-01T00:00:00Z' },
      { url: `https://panel.example.com/tienda/tienda/producto/${HAMMER.id}`, lastModified: HAMMER.updatedAt },
    ]);
    const many = Array.from({ length: 60_000 }, (_, index) => ({ id: String(index), updatedAt: HAMMER.updatedAt }));
    expect(sitemapUrls(BASE, [{ entry: { slug: 'tienda', updatedAt: HAMMER.updatedAt }, products: many }])).toHaveLength(50_000);
  });
});

describe('what the buyer reads', () => {
  it('says the unit and the stock state in Spanish', () => {
    expect(perUnitLabel('meter')).toBe('por metro');
    expect(perUnitLabel('unknown')).toBe('por pieza');
    expect(availabilityLabel('in_stock')).toBe('Disponible');
    expect(availabilityLabel('low_stock')).toBe('Pocas piezas');
    expect(availabilityLabel('out_of_stock')).toBe('Agotado');
  });

  it('writes the structured data of a product with the price in pesos and the stock state', () => {
    const data = productJsonLd(BASE, { slug: 'tienda', name: 'Tlapalería Torres' }, HAMMER) as Record<string, any>;
    expect(data['@type']).toBe('Product');
    expect(data.url).toBe(`https://panel.example.com/tienda/tienda/producto/${HAMMER.id}`);
    expect(data.image).toBe(HAMMER.imageUrl);
    expect(data.offers).toMatchObject({
      priceCurrency: 'MXN',
      price: '189.00',
      availability: 'https://schema.org/LimitedAvailability',
      seller: { name: 'Tlapalería Torres' },
    });
    expect(schemaPrice(1_234_567_530)).toBe('123456.753');
  });

  it('escapes the structured data so a name cannot close the script', () => {
    const text = jsonLdText({ name: '</script><script>alert(1)</script> & co' });
    expect(text).not.toContain('<');
    expect(text).not.toContain('>');
    expect(JSON.parse(text)).toEqual({ name: '</script><script>alert(1)</script> & co' });
  });

  it('describes the store without an empty description', () => {
    const data = storeJsonLd(BASE, { slug: 'tienda', name: 'Tienda', description: null, categories: [], productCount: 0, updatedAt: '' });
    expect(data).toEqual({
      '@context': 'https://schema.org',
      '@type': 'Store',
      name: 'Tienda',
      url: 'https://panel.example.com/tienda/tienda',
      currenciesAccepted: 'MXN',
    });
  });
});

describe('the owner forms', () => {
  it('reads units with up to three decimals as thousandths', () => {
    expect(parseUnitsToMilli('2')).toBe(2000);
    expect(parseUnitsToMilli('0,5')).toBe(500);
    expect(parseUnitsToMilli('1.255')).toBe(1255);
    for (const wrong of ['-1', '1.2345', 'abc', '', '1e3']) {
      expect(parseUnitsToMilli(wrong), wrong).toBeNull();
    }
    expect(milliToUnitsText(2000)).toBe('2');
    expect(milliToUnitsText(500)).toBe('0.5');
    expect(milliToUnitsText(1255)).toBe('1.255');
  });

  it('reads the settings and names the first wrong field', () => {
    expect(
      readSettingsForm(
        form({ slug: 'Tlapaleria-Torres', displayName: ' Tlapalería ', description: '', safetyMargin: '2', lowStock: '3', enabled: 'on' }),
      ),
    ).toEqual({
      ok: true,
      settings: {
        slug: 'tlapaleria-torres',
        displayName: 'Tlapalería',
        description: null,
        enabled: true,
        safetyMarginMilli: 2000,
        lowStockMilli: 3000,
      },
    });
    expect(readSettingsForm(form({ slug: 'a--b', displayName: 'x' }))).toEqual({ ok: false, field: 'slug' });
    expect(readSettingsForm(form({ slug: 'tienda', displayName: 'x', safetyMargin: '-1' }))).toEqual({ ok: false, field: 'safetyMargin' });
    expect(readSettingsForm(form({ slug: 'tienda', displayName: 'x' }))).toMatchObject({ ok: true, settings: { enabled: false } });
  });

  it('accepts only plain https photos', () => {
    expect(isAcceptableImageUrl('https://cdn.example.com/a.jpg')).toBe(true);
    for (const url of ['http://cdn.example.com/a.jpg', 'javascript:alert(1)', 'https://u:p@cdn.example.com/a.jpg', 'https://x.com/a b']) {
      expect(isAcceptableImageUrl(url), url).toBe(false);
    }
    expect(readPublicationForm(form({ imageUrl: 'javascript:alert(1)' }))).toEqual({ ok: false, field: 'imageUrl' });
    expect(readPublicationForm(form({ category: ' Herramienta ', safetyMargin: '' }))).toEqual({
      ok: true,
      publication: { category: 'Herramienta', description: null, imageUrl: null, safetyMarginMilli: null },
    });
  });

  it('explains what the core refused', () => {
    expect(storefrontFailureOf(409, { code: 'slug_taken' })).toBe('slug_taken');
    expect(storefrontFailureOf(422, { field: 'safetyMarginMilli' })).toBe('safetyMargin');
    expect(storefrontFailureOf(422, { field: 'imageUrl' })).toBe('imageUrl');
    expect(storefrontFailureOf(0, {})).toBe('unavailable');
    expect(storefrontFailureText('slug_taken')).toContain('Otro negocio');
    expect(storefrontFailureText('<script>')).toBeNull();
  });
});

describe('the public client', () => {
  function fakeFetch(status: number, body: unknown) {
    const calls: { url: string; init?: RequestInit & { next?: { revalidate?: number; tags?: string[] } } }[] = [];
    const fetcher = async (url: string, init?: RequestInit & { next?: { revalidate?: number; tags?: string[] } }) => {
      calls.push({ url, init });
      return new Response(status === 204 ? null : JSON.stringify(body), { status });
    };
    return { calls, fetcher };
  }

  it('asks the core without a token and lets Next keep the answer a minute', async () => {
    const { calls, fetcher } = fakeFetch(200, { items: [], page: 1, pageSize: 24, totalItems: 0 });
    const api = createPublicStorefrontApi(new URL('http://core:8080'), fetcher);
    const result = await api.products('tienda', { query: 'clavo', category: 'Eléctrico', page: 2 });
    expect(result.ok).toBe(true);
    const [call] = calls;
    expect(call?.url).toBe('http://core:8080/public/storefronts/tienda/products?page=2&query=clavo&category=El%C3%A9ctrico');
    expect(call?.init?.next?.revalidate).toBe(60);
    expect(call?.init?.next?.tags).toEqual(['storefront']);
    expect(JSON.stringify(call?.init?.headers ?? {})).not.toMatch(/authorization/i);
  });

  it('tells a missing storefront from a busy or absent core', async () => {
    expect(await createPublicStorefrontApi(new URL('http://core'), fakeFetch(404, {}).fetcher).storefront('x-y')).toEqual({
      ok: false,
      reason: 'not_found',
    });
    expect(await createPublicStorefrontApi(new URL('http://core'), fakeFetch(429, {}).fetcher).storefront('x-y')).toEqual({
      ok: false,
      reason: 'busy',
    });
    const failing = async () => {
      throw new Error('down');
    };
    expect(await createPublicStorefrontApi(new URL('http://core'), failing).directory()).toEqual({ ok: false, reason: 'unavailable' });
  });
});
