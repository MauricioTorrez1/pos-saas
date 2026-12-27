import type { Metadata } from 'next';
import Link from 'next/link';
import { formatStorefrontPrice, perUnitLabel } from '@/lib/storefront/storefront';
import { milliToUnitsText, storefrontFailureOf, storefrontFailureText } from '@/lib/storefront/storefront-form';
import { getStorefrontApi } from '@/lib/server';
import { publishProductAction, saveStorefrontSettingsAction, unpublishProductAction } from './actions';

export const metadata: Metadata = { title: 'Tienda en línea' };
export const dynamic = 'force-dynamic';

interface StorefrontSettingsPageProps {
  searchParams: Promise<{ q?: string; publicados?: string; saved?: string; failed?: string }>;
}

const SAVED_TEXTS: Record<string, string> = {
  settings: 'Ajustes de la tienda guardados.',
  product: 'Producto publicado. Puede tardar hasta un minuto en verse en la tienda.',
  unpublished: 'Producto quitado de la tienda.',
};

/**
 * The owner's screen of the public storefront (F3-01, F3-02, ADR 0155): its address, name and description, whether it
 * is on, the safety margin of the web stock, and which products are public with their category, photo and text.
 */
export default async function StorefrontSettingsPage({ searchParams }: StorefrontSettingsPageProps) {
  const params = await searchParams;
  const query = params.q?.trim().slice(0, 80) || null;
  const onlyPublished = params.publicados === '1';
  const api = await getStorefrontApi();
  const [settings, products] = await Promise.all([api.settings(), api.products(query, onlyPublished)]);

  return (
    <>
      <div className="shell__heading">
        <h1>Tienda en línea</h1>
        <p>
          Tus clientes ven en internet los productos que publiques, con su precio con IVA y si hay o no. Nunca ven el
          costo ni cuántas piezas tienes: la web aparta un margen por si la caja ya vendió sin internet.
        </p>
      </div>

      {params.saved && SAVED_TEXTS[params.saved] && (
        <p className="notice notice--ok" role="status">
          {SAVED_TEXTS[params.saved]}
        </p>
      )}
      {params.failed && (
        <p className="notice notice--danger" role="alert">
          {storefrontFailureText(params.failed) ?? storefrontFailureText('invalid')}
        </p>
      )}

      {!settings.ok ? (
        <p className="notice notice--danger" role="alert">
          {storefrontFailureText(storefrontFailureOf(settings.status, settings.problem))}
        </p>
      ) : (
        <section className="panel stack" aria-labelledby="storefront-settings">
          <h2 id="storefront-settings">Ajustes</h2>
          {settings.data.enabled && settings.data.slug ? (
            <p>
              Tu tienda está encendida en{' '}
              <Link href={`/tienda/${settings.data.slug}`} target="_blank">
                /tienda/{settings.data.slug}
              </Link>
              .
            </p>
          ) : (
            <p className="field__hint">La tienda está apagada: nadie la ve hasta que la enciendas.</p>
          )}
          <form action={saveStorefrontSettingsAction} className="form">
            <label className="field">
              <span>Dirección de la tienda</span>
              <input name="slug" defaultValue={settings.data.slug ?? ''} required maxLength={40} pattern="[a-z0-9][a-z0-9\-]{1,38}[a-z0-9]" />
              <span className="field__hint">Solo minúsculas, números y guiones; por ejemplo, tlapaleria-torres.</span>
            </label>
            <label className="field">
              <span>Nombre que verán tus clientes</span>
              <input name="displayName" defaultValue={settings.data.displayName ?? ''} required maxLength={80} />
            </label>
            <label className="field">
              <span>Descripción (opcional)</span>
              <textarea name="description" defaultValue={settings.data.description ?? ''} maxLength={300} rows={2} />
            </label>
            <div className="form__row">
              <label className="field field--narrow">
                <span>Margen de seguridad</span>
                <input name="safetyMargin" inputMode="decimal" defaultValue={milliToUnitsText(settings.data.safetyMarginMilli)} />
                <span className="field__hint">Piezas (o metros, kilos) que la web no promete.</span>
              </label>
              <label className="field field--narrow">
                <span>«Pocas piezas» desde</span>
                <input name="lowStock" inputMode="decimal" defaultValue={milliToUnitsText(settings.data.lowStockMilli)} />
                <span className="field__hint">Con esto o menos después del margen.</span>
              </label>
            </div>
            <label className="field field--check">
              <input type="checkbox" name="enabled" defaultChecked={settings.data.enabled} /> <span>Tienda encendida</span>
            </label>
            <input type="hidden" name="returnQuery" value={query ?? ''} />
            <input type="hidden" name="returnPublished" value={onlyPublished ? '1' : ''} />
            <div className="form__actions">
              <button type="submit" className="button">
                Guardar ajustes
              </button>
            </div>
          </form>
        </section>
      )}

      <section className="stack" aria-labelledby="storefront-products">
        <h2 id="storefront-products">Productos</h2>
        <form method="get" action="/storefront" className="form form--inline" role="search">
          <label className="field">
            <span>Buscar en el catálogo</span>
            <input name="q" type="search" defaultValue={query ?? ''} maxLength={80} />
          </label>
          <label className="field field--check">
            <input type="checkbox" name="publicados" value="1" defaultChecked={onlyPublished} /> <span>Solo publicados</span>
          </label>
          <button type="submit" className="button button--quiet">
            Buscar
          </button>
        </form>
        {!products.ok ? (
          <p className="notice notice--danger" role="alert">
            {storefrontFailureText(storefrontFailureOf(products.status, products.problem))}
          </p>
        ) : products.data.length === 0 ? (
          <p>No hay productos con esa búsqueda.</p>
        ) : (
          <ul className="stack" aria-label="Productos del catálogo">
            {products.data.map((product) => (
              <li key={product.id} className="panel stack" data-testid="storefront-product">
                <p className="panel__label">
                  {product.published ? 'Publicado' : 'No publicado'}
                  {!product.active ? ' · Inactivo en el catálogo: no se ve' : ''}
                  {product.unitPriceE4 === 0 ? ' · Sin precio: no se ve' : ''}
                </p>
                <p className="panel__value">{product.name}</p>
                <p className="panel__detail">
                  {formatStorefrontPrice(product.unitPriceE4)} {perUnitLabel(product.unit)}, IVA incluido
                </p>
                <form action={publishProductAction} className="form">
                  <input type="hidden" name="productId" value={product.id} />
                  <input type="hidden" name="returnQuery" value={query ?? ''} />
                  <input type="hidden" name="returnPublished" value={onlyPublished ? '1' : ''} />
                  <div className="form__row">
                    <label className="field">
                      <span>Categoría de {product.name}</span>
                      <input name="category" defaultValue={product.category ?? ''} maxLength={60} />
                    </label>
                    <label className="field">
                      <span>Foto (dirección https)</span>
                      <input name="imageUrl" type="url" defaultValue={product.imageUrl ?? ''} maxLength={500} placeholder="https://" />
                    </label>
                    <label className="field field--narrow">
                      <span>Margen propio</span>
                      <input
                        name="safetyMargin"
                        inputMode="decimal"
                        defaultValue={product.safetyMarginMilli === null ? '' : milliToUnitsText(product.safetyMarginMilli)}
                        placeholder="El de la tienda"
                      />
                    </label>
                  </div>
                  <label className="field">
                    <span>Descripción</span>
                    <textarea name="description" defaultValue={product.description ?? ''} maxLength={1000} rows={2} />
                  </label>
                  <div className="form__actions">
                    <button type="submit" className="button">
                      {product.published ? 'Guardar' : 'Publicar'}
                    </button>
                  </div>
                </form>
                {product.published && (
                  <form action={unpublishProductAction}>
                    <input type="hidden" name="productId" value={product.id} />
                    <input type="hidden" name="returnQuery" value={query ?? ''} />
                    <input type="hidden" name="returnPublished" value={onlyPublished ? '1' : ''} />
                    <button type="submit" className="button button--quiet">
                      Quitar de la tienda
                    </button>
                  </form>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
