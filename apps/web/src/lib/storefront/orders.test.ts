import { describe, expect, it } from 'vitest';
import {
  addToCart,
  cartStorageKey,
  cartSubtotalCents,
  MAX_CART_LINES,
  parseStoredCart,
  quantityText,
  readQuantity,
  setQuantity,
  type CartLine,
} from './cart';
import type { PanelConfig } from '../config';
import {
  checkOrderBody,
  createWebOrdersApi,
  orderProblemOf,
  orderProblemMessage,
  placeOrder,
  readOrderSettingsForm,
  reservationLabel,
  saleFolioLabel,
  salePaymentLabel,
  saleTaxLabel,
  type PlaceOrderBody,
} from './orders';

const HAMMER = '0192f3a4-7b1c-7e2d-8a3f-5c9d1e2b4c01';
const WIRE = '0192f3a4-7b1c-7e2d-8a3f-5c9d1e2b4c02';

const hammer: CartLine = { productId: HAMMER, name: 'Martillo de uña', unit: 'piece', unitPriceE4: 1_890_000, quantityMilli: 2000 };
const wire: CartLine = { productId: WIRE, name: 'Cable calibre 12', unit: 'meter', unitPriceE4: 185_000, quantityMilli: 2500 };

function body(overrides: Partial<PlaceOrderBody> = {}): PlaceOrderBody {
  return {
    lines: [{ productId: HAMMER, quantityMilli: 1000 }],
    fulfilment: 'pickup',
    contactName: '  Ana López ',
    contactPhone: '55 1234 5678',
    contactEmail: '',
    deliveryAddress: 'ignorada al recoger',
    notes: '  ',
    ...overrides,
  };
}

describe('the cart (F3-03, ADR 0162)', () => {
  it('reads quantities in the unit of the product: whole pieces, three decimals otherwise', () => {
    expect(readQuantity('2', 'piece')).toBe(2000);
    expect(readQuantity('1.5', 'piece')).toBeNull();
    expect(readQuantity('1,25', 'meter')).toBe(1250);
    expect(readQuantity('0', 'meter')).toBeNull();
    expect(readQuantity('10000', 'kilogram')).toBeNull();
    expect(readQuantity('abc', 'liter')).toBeNull();
    expect(quantityText(2500)).toBe('2.5');
    expect(quantityText(3000)).toBe('3');
  });

  it('adds to a line already there, changes and removes lines, and stops at the limits', () => {
    const cart = addToCart(addToCart([], hammer), { ...hammer, quantityMilli: 1000 });
    expect(cart).toEqual([{ ...hammer, quantityMilli: 3000 }]);
    expect(setQuantity(cart, HAMMER, 5000)[0]?.quantityMilli).toBe(5000);
    expect(setQuantity(cart, HAMMER, 0)).toEqual([]);
    expect(addToCart(cart, { ...hammer, quantityMilli: 9_999_000 })).toEqual(cart);
    const full = Array.from({ length: MAX_CART_LINES }, (_, index) => ({ ...wire, productId: `${WIRE.slice(0, -2)}${String(index).padStart(2, '0')}` }));
    expect(addToCart(full, hammer)).toHaveLength(MAX_CART_LINES);
  });

  it('estimates the subtotal with the rounding of the register', () => {
    // 2 × $189.00 + 2.5 m × $18.50 = $378.00 + $46.25.
    expect(cartSubtotalCents([hammer, wire])).toBe(42_425);
  });

  it('keeps one cart per storefront and ignores what was edited by hand', () => {
    expect(cartStorageKey('tlapaleria-e2e')).toBe('tienda:tlapaleria-e2e:carrito');
    expect(parseStoredCart(JSON.stringify([hammer, wire]))).toEqual([hammer, wire]);
    expect(parseStoredCart('no es json')).toEqual([]);
    expect(parseStoredCart('{"a":1}')).toEqual([]);
    expect(
      parseStoredCart(
        JSON.stringify([
          { ...hammer, quantityMilli: 1500 },
          { ...wire, unit: 'yarda' },
          { ...wire, productId: 'x' },
          { ...wire, unitPriceE4: -1 },
          wire,
          wire,
        ]),
      ),
    ).toEqual([wire]);
  });
});

describe('the checkout (F3-03, ADR 0162)', () => {
  it('trims the contact data, keeps the digits of the phone and drops the address of a pickup', () => {
    expect(checkOrderBody(body())).toEqual({
      ok: true,
      body: { lines: [{ productId: HAMMER, quantityMilli: 1000 }], fulfilment: 'pickup', contactName: 'Ana López', contactPhone: '5512345678', contactEmail: null, deliveryAddress: null, notes: null },
    });
  });

  it('names the first field that is wrong', () => {
    expect(checkOrderBody(body({ lines: [] }))).toEqual({ ok: false, field: 'lines' });
    expect(checkOrderBody(body({ contactName: ' ' }))).toEqual({ ok: false, field: 'contactName' });
    expect(checkOrderBody(body({ contactPhone: '123' }))).toEqual({ ok: false, field: 'contactPhone' });
    expect(checkOrderBody(body({ contactEmail: 'sin-arroba' }))).toEqual({ ok: false, field: 'contactEmail' });
    expect(checkOrderBody(body({ fulfilment: 'delivery', deliveryAddress: ' ' }))).toEqual({ ok: false, field: 'deliveryAddress' });
  });

  it('sends the idempotency key and the solved challenge, and reads the products without stock', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fetcher = (async (url: URL, init: RequestInit) => {
      calls.push({ url: String(url), init });
      return new Response(JSON.stringify({ code: 'insufficient_stock', productIds: [HAMMER] }), { status: 409 });
    }) as unknown as typeof fetch;
    const checked = checkOrderBody(body());
    if (!checked.ok) {
      throw new Error('the body is valid');
    }
    const result = await placeOrder(new URL('http://core'), 'tlapaleria-e2e', 'key-1', checked.body, { challenge: 'c', solution: '7' }, fetcher);

    expect(calls[0]?.url).toBe('http://core/public/storefronts/tlapaleria-e2e/orders');
    expect((calls[0]?.init.headers as Record<string, string>)['Idempotency-Key']).toBe('key-1');
    expect(JSON.parse(String(calls[0]?.init.body))).toMatchObject({ challenge: 'c', solution: '7', contactPhone: '5512345678' });
    expect(result).toEqual({ ok: false, problem: { code: 'insufficient_stock', fieldErrors: [{ field: HAMMER, code: 'product' }], providerMessage: null } });
  });

  it('turns a refusal into a field to point at, and explains every refusal in Spanish', () => {
    expect(orderProblemOf({ code: 'invalid_order', field: 'contactPhone' }).fieldErrors).toEqual([{ field: 'contactPhone', code: 'invalid' }]);
    expect(orderProblemOf(null).code).toBe('unavailable');
    expect(orderProblemMessage('insufficient_stock')).toMatch(/existencia/u);
    expect(orderProblemMessage('algo-nuevo')).toMatch(/No pudimos comunicarnos/u);
    expect(reservationLabel({ state: 'released', releaseReason: 'expired' })).toBe('Liberado: venció sin pago');
  });
});

describe('the order settings form (ADR 0162)', () => {
  function form(fields: Record<string, string>): FormData {
    const data = new FormData();
    Object.entries(fields).forEach(([name, value]) => data.set(name, value));
    return data;
  }

  it('reads minutes, the fulfilment options and the fee in pesos', () => {
    expect(readOrderSettingsForm(form({ reservationMinutes: '45', deliveryEnabled: 'on', deliveryFee: '$49.90', deliveryArea: ' Centro ' }))).toEqual({
      ok: true,
      settings: { reservationMinutes: 45, pickupEnabled: false, deliveryEnabled: true, deliveryFeeCents: 4990, deliveryArea: 'Centro' },
    });
  });

  it('refuses a reservation out of range, no way to receive the order and a bad fee', () => {
    expect(readOrderSettingsForm(form({ reservationMinutes: '2', pickupEnabled: 'on' }))).toEqual({ ok: false, field: 'reservationMinutes' });
    expect(readOrderSettingsForm(form({ reservationMinutes: '30' }))).toEqual({ ok: false, field: 'fulfilment' });
    expect(readOrderSettingsForm(form({ reservationMinutes: '30', pickupEnabled: 'on', deliveryFee: 'gratis' }))).toEqual({ ok: false, field: 'deliveryFee' });
  });
});

describe('the sale of a paid web order (F3-06, ADR 0165)', () => {
  it('names the sale by the folio of the register of the online shop', () => {
    expect(saleFolioLabel({ registerCode: 'WEB', folio: 12 })).toBe('WEB-000012');
    expect(saleFolioLabel({ registerCode: 'WEB2', folio: 1_234_567 })).toBe('WEB2-1234567');
  });

  it('says the VAT of each line and how it was paid', () => {
    expect(saleTaxLabel({ taxFactor: 'rate', taxRateBp: 1600 })).toBe('IVA 16%');
    expect(saleTaxLabel({ taxFactor: 'rate', taxRateBp: 0 })).toBe('IVA 0%');
    expect(saleTaxLabel({ taxFactor: 'exempt', taxRateBp: 0 })).toBe('Exento');
    expect(salePaymentLabel('web')).toBe('Pago en línea');
    expect(reservationLabel({ state: 'released', releaseReason: 'fulfilled' })).toBe('Liberado: se volvió venta');
  });

  it('reads the sale of an order from the core with the session token', async () => {
    const calls: string[] = [];
    const fetcher = (async (url: URL, init: RequestInit) => {
      calls.push(`${url.toString()} ${(init.headers as Record<string, string>).Authorization}`);
      return new Response('{"id":"x"}', { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as unknown as typeof fetch;
    const api = createWebOrdersApi({ coreApiUrl: new URL('http://core.test') } as PanelConfig, 'token', fetcher);
    const sale = await api.sale(HAMMER);
    expect(sale.ok).toBe(true);
    expect(calls).toEqual([`http://core.test/storefront/orders/${HAMMER}/sale Bearer token`]);
  });
});
