// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cartStorageKey, type CartLine } from '@/lib/storefront/cart';
import type { CheckoutOptions, PublicOrder } from '@/lib/storefront/orders';
import { AddToCart, CartLink } from './cart-parts';
import { CheckoutForm, type CheckoutActions } from './checkout-form';

const push = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ push }) }));
vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

const SLUG = 'tlapaleria-e2e';
const HAMMER = '0192f3a4-7b1c-7e2d-8a3f-5c9d1e2b4c01';
const hammer: CartLine = { productId: HAMMER, name: 'Martillo de uña', unit: 'piece', unitPriceE4: 1_890_000, quantityMilli: 2000 };
const OPTIONS: CheckoutOptions = { pickupEnabled: true, deliveryEnabled: true, deliveryFeeCents: 5000, deliveryArea: 'Centro', reservationMinutes: 30 };
const ORDER_ID = '0192f3a4-7b1c-7e2d-8a3f-5c9d1e2b4c99';

function actions(overrides: Partial<CheckoutActions> = {}): CheckoutActions {
  return {
    requestChallenge: vi.fn(async () => ({ ok: true as const, value: { challenge: 'c', bits: 0 } })),
    placeOrder: vi.fn(async () => ({ ok: true as const, value: { id: ORDER_ID } as PublicOrder })),
    ...overrides,
  };
}

const solve = async () => '0';

function fillContact(): void {
  fireEvent.change(screen.getByLabelText('Tu nombre'), { target: { value: 'Ana López' } });
  fireEvent.change(screen.getByLabelText('Tu teléfono'), { target: { value: '55 1234 5678' } });
}

beforeEach(() => {
  window.localStorage.clear();
  push.mockReset();
});
afterEach(cleanup);

describe('AddToCart and CartLink (F3-03)', () => {
  it('adds whole pieces to the cart of the storefront and counts them in the bar', () => {
    render(
      <>
        <CartLink slug={SLUG} />
        <AddToCart slug={SLUG} product={{ id: HAMMER, name: 'Martillo de uña', unit: 'piece', unitPriceE4: 1_890_000, availability: 'low_stock' }} />
      </>,
    );
    fireEvent.change(screen.getByLabelText(/Cantidad/u), { target: { value: '1.5' } });
    fireEvent.click(screen.getByRole('button', { name: 'Agregar al carrito' }));
    expect(screen.getByText('Escribe un número entero de piezas.')).toBeTruthy();

    fireEvent.change(screen.getByLabelText(/Cantidad/u), { target: { value: '2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Agregar al carrito' }));
    expect(screen.getByText(/Agregado al carrito/u)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Carrito (1)' })).toBeTruthy();
    expect(JSON.parse(window.localStorage.getItem(cartStorageKey(SLUG)) ?? '[]')).toEqual([hammer]);
  });

  it('offers nothing for a product sold out on the web', () => {
    render(<AddToCart slug={SLUG} product={{ id: HAMMER, name: 'Martillo', unit: 'piece', unitPriceE4: 1, availability: 'out_of_stock' }} />);
    expect(screen.queryByRole('button', { name: 'Agregar al carrito' })).toBeNull();
  });
});

describe('CheckoutForm (F3-03, ADR 0162)', () => {
  it('shows the estimate with the delivery fee, places the order with one key per cart and opens its page', async () => {
    window.localStorage.setItem(cartStorageKey(SLUG), JSON.stringify([hammer]));
    const fake = actions();
    render(<CheckoutForm slug={SLUG} options={OPTIONS} actions={fake} solve={solve} />);

    expect(screen.getByTestId('cart-total').textContent).toBe('$378.00');
    fireEvent.click(screen.getByLabelText(/Entrega a domicilio/u));
    expect(screen.getByTestId('cart-total').textContent).toBe('$428.00');
    expect(screen.getByText('Entregamos en: Centro')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Dirección de entrega'), { target: { value: 'Hidalgo 12' } });
    fillContact();
    fireEvent.click(screen.getByRole('button', { name: 'Hacer pedido' }));

    await vi.waitFor(() => expect(push).toHaveBeenCalledWith(`/tienda/${SLUG}/pedido/${ORDER_ID}`));
    const [slug, key, body, trap, solved] = vi.mocked(fake.placeOrder).mock.calls[0]!;
    expect(slug).toBe(SLUG);
    expect(key).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7/u);
    expect(body).toMatchObject({ fulfilment: 'delivery', deliveryAddress: 'Hidalgo 12', lines: [{ productId: HAMMER, quantityMilli: 2000 }] });
    expect(trap).toBe('');
    expect(solved).toEqual({ challenge: 'c', solution: '0' });
    expect(window.localStorage.getItem(cartStorageKey(SLUG))).toBeNull();
  });

  it('reuses the key when the same checkout is retried and points at a product without stock', async () => {
    window.localStorage.setItem(cartStorageKey(SLUG), JSON.stringify([hammer]));
    const fake = actions({
      placeOrder: vi.fn(async () => ({
        ok: false as const,
        problem: { code: 'insufficient_stock', fieldErrors: [{ field: HAMMER, code: 'product' }], providerMessage: null },
      })),
    });
    render(<CheckoutForm slug={SLUG} options={OPTIONS} actions={fake} solve={solve} />);
    fillContact();
    fireEvent.click(screen.getByRole('button', { name: 'Hacer pedido' }));
    expect(await screen.findByText(/Ya no alcanza la existencia de algunos productos/u)).toBeTruthy();
    expect(screen.getByText(/baja la cantidad o quítalo/u)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Hacer pedido' }));
    await vi.waitFor(() => expect(fake.placeOrder).toHaveBeenCalledTimes(2));
    const calls = vi.mocked(fake.placeOrder).mock.calls;
    expect(calls[1]![1]).toBe(calls[0]![1]);
    expect(push).not.toHaveBeenCalled();
  });

  it('says the cart is empty', () => {
    render(<CheckoutForm slug={SLUG} options={OPTIONS} actions={actions()} solve={solve} />);
    expect(screen.getByText('Tu carrito está vacío.')).toBeTruthy();
  });
});
