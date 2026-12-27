// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { StorefrontProduct } from '@/lib/storefront/storefront';
import { ProductCard, StorefrontPhoto } from './storefront-parts';

afterEach(cleanup);

const WIRE: StorefrontProduct = {
  id: '01900000-0000-7000-8000-000000000002',
  name: 'Cable calibre 12',
  unit: 'meter',
  unitPriceE4: 185_000,
  category: 'Eléctrico',
  imageUrl: null,
  description: null,
  availability: 'out_of_stock',
  updatedAt: '2026-12-26T12:00:00Z',
};

describe('ProductCard', () => {
  it('shows the price with VAT per unit, the category and the stock state in words', () => {
    render(
      <ul>
        <ProductCard slug="tienda" product={WIRE} />
      </ul>,
    );

    expect(screen.getByRole('link', { name: /Cable calibre 12/ }).getAttribute('href')).toBe(`/tienda/tienda/producto/${WIRE.id}`);
    expect(screen.getByText('$18.50')).toBeTruthy();
    expect(screen.getByText('por metro, IVA incluido')).toBeTruthy();
    expect(screen.getByText('Eléctrico')).toBeTruthy();
    expect(screen.getByText('Agotado')).toBeTruthy();
  });

  it('carries the id and unit an order will need', () => {
    const { container } = render(
      <ul>
        <ProductCard slug="tienda" product={WIRE} />
      </ul>,
    );

    const card = container.querySelector('li');
    expect(card?.dataset.productId).toBe(WIRE.id);
    expect(card?.dataset.unit).toBe('meter');
  });
});

describe('StorefrontPhoto', () => {
  it('loads the owner photo without telling the page that asked', () => {
    render(<StorefrontPhoto product={{ name: 'Martillo', imageUrl: 'https://cdn.example.com/m.jpg' }} />);

    const image = screen.getByRole('img', { name: 'Martillo' });
    expect(image.getAttribute('referrerpolicy')).toBe('no-referrer');
    expect(image.getAttribute('loading')).toBe('lazy');
  });
});
