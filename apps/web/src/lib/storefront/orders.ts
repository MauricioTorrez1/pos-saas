import { formatCents, parseCents } from '@pos-saas/money';
import { createCoreCaller, type CoreResult } from '../catalog/core-api';
import type { PanelConfig } from '../config';
import { callPublicCore, type PortalProblem, type PortalResult, type SolvedChallenge } from '../self-invoice/portal-api';
import type { Challenge } from '../self-invoice/proof-of-work';

/** The states of a web order (ADR 0162). */
export type OrderStatus = 'awaiting_payment' | 'paid' | 'expired' | 'cancelled';
/** How the buyer gets the order. */
export type Fulfilment = 'pickup' | 'delivery';

/** How a storefront takes orders (`GET /public/storefronts/{slug}/checkout`). */
export interface CheckoutOptions {
  pickupEnabled: boolean;
  deliveryEnabled: boolean;
  deliveryFeeCents: number;
  deliveryArea: string | null;
  reservationMinutes: number;
}

/** A line of a placed order, with the catalog's price when it was ordered. */
export interface OrderLine {
  productId: string;
  name: string;
  unit: string;
  unitPriceE4: number;
  quantityMilli: number;
  lineTotalCents: number;
}

/** An order as the buyer sees it: no phone, email or address. */
export interface PublicOrder {
  id: string;
  status: OrderStatus;
  fulfilment: Fulfilment;
  contactName: string;
  lines: OrderLine[];
  subtotalCents: number;
  deliveryFeeCents: number;
  totalCents: number;
  placedAt: string;
  expiresAt: string;
  paymentUrl: string | null;
}

/** What the panel sends to place an order. The prices are the core's; only ids and quantities go. */
export interface PlaceOrderBody {
  lines: { productId: string; quantityMilli: number }[];
  fulfilment: Fulfilment;
  contactName: string;
  contactPhone: string;
  contactEmail: string | null;
  deliveryAddress: string | null;
  notes: string | null;
}

/** An order in the owner's list. */
export interface OrderSummary {
  id: string;
  status: OrderStatus;
  fulfilment: Fulfilment;
  contactName: string;
  contactPhone: string;
  totalCents: number;
  lineCount: number;
  placedAt: string;
  expiresAt: string;
}

/** A reservation of an order, as the owner sees it. */
export interface OrderReservation {
  id: string;
  productId: string;
  productName: string;
  quantityMilli: number;
  expiresAt: string;
  state: 'active' | 'released' | 'lapsed';
  releaseReason: 'expired' | 'cancelled' | 'fulfilled' | null;
  releasedAt: string | null;
}

/** An order with everything the owner needs to serve it. */
export interface OrderDetail {
  summary: OrderSummary;
  contactEmail: string | null;
  deliveryAddress: string | null;
  notes: string | null;
  lines: OrderLine[];
  reservations: OrderReservation[];
  subtotalCents: number;
  deliveryFeeCents: number;
  paymentProvider: string;
  paymentReference: string | null;
  paidAt: string | null;
  closedAt: string | null;
  /** The sale the paid order became (F3-06, ADR 0165), or null while it has none. */
  sale: OrderSaleLink | null;
}

/** The sale of a paid order, enough to name it and link to it. */
export interface OrderSaleLink {
  id: string;
  registerCode: string;
  folio: number;
  businessDate: string;
  totalCents: number;
}

/** A line of the sale of a web order, with its VAT split out as the register does. */
export interface WebSaleLine {
  productName: string;
  unit: string;
  quantityMilli: number;
  unitPriceE4: number;
  taxFactor: 'rate' | 'exempt';
  taxRateBp: number;
  subtotalCents: number;
  taxCents: number;
  lineTotalCents: number;
}

/** The sale a paid web order became. */
export interface WebSale {
  id: string;
  registerCode: string;
  folio: number;
  businessDate: string;
  subtotalCents: number;
  taxCents: number;
  totalCents: number;
  lines: WebSaleLine[];
  payments: { method: string; amountCents: number; reference: string | null }[];
}

const FOLIO_DIGITS = 6;

/**
 * The folio of a sale as the tickets print it: the code of its register and six digits.
 *
 * @param sale - The register code and the folio number.
 * @returns For example «WEB-000012».
 */
export function saleFolioLabel(sale: Pick<OrderSaleLink, 'registerCode' | 'folio'>): string {
  return `${sale.registerCode}-${String(sale.folio).padStart(FOLIO_DIGITS, '0')}`;
}

/**
 * The VAT of a sale line in words.
 *
 * @param line - The factor and rate of the line.
 * @returns «IVA 16%», «IVA 0%» or «Exento».
 */
export function saleTaxLabel(line: Pick<WebSaleLine, 'taxFactor' | 'taxRateBp'>): string {
  return line.taxFactor === 'exempt' ? 'Exento' : `IVA ${line.taxRateBp / 100}%`;
}

/**
 * How a sale was paid, in words.
 *
 * @param method - The payment method the core stores.
 * @returns For example «Pago en línea».
 */
export function salePaymentLabel(method: string): string {
  return method === 'web' ? 'Pago en línea' : method;
}

/** How the storefront takes orders, as the owner sets it. */
export interface OrderSettings {
  reservationMinutes: number;
  pickupEnabled: boolean;
  deliveryEnabled: boolean;
  deliveryFeeCents: number;
  deliveryArea: string | null;
}

const STATUS_LABELS: Readonly<Record<OrderStatus, string>> = {
  awaiting_payment: 'Esperando pago',
  paid: 'Pagado',
  expired: 'Vencido',
  cancelled: 'Cancelado',
};

/**
 * The name of a state in Spanish.
 *
 * @param status - The state.
 * @returns Its label.
 */
export function orderStatusLabel(status: OrderStatus): string {
  return STATUS_LABELS[status] ?? status;
}

/**
 * How the buyer gets the order, in words.
 *
 * @param fulfilment - Pickup or delivery.
 * @returns «Recoger en tienda» or «Entrega a domicilio».
 */
export function fulfilmentLabel(fulfilment: Fulfilment): string {
  return fulfilment === 'delivery' ? 'Entrega a domicilio' : 'Recoger en tienda';
}

const RESERVATION_LABELS: Readonly<Record<OrderReservation['state'], string>> = {
  active: 'Apartado',
  released: 'Liberado',
  lapsed: 'Venció (se libera en el siguiente barrido)',
};

const RELEASE_LABELS: Readonly<Record<NonNullable<OrderReservation['releaseReason']>, string>> = {
  expired: 'venció sin pago',
  cancelled: 'pedido cancelado',
  fulfilled: 'se volvió venta',
};

/**
 * The state of a reservation in words.
 *
 * @param reservation - The reservation.
 * @returns For example «Liberado: venció sin pago».
 */
export function reservationLabel(reservation: Pick<OrderReservation, 'state' | 'releaseReason'>): string {
  const label = RESERVATION_LABELS[reservation.state] ?? reservation.state;
  return reservation.releaseReason ? `${label}: ${RELEASE_LABELS[reservation.releaseReason]}` : label;
}

/**
 * A time as the buyer reads it in Mexico City.
 *
 * @param iso - An ISO-8601 instant.
 * @returns For example «27 dic 2026, 14:35».
 */
export function formatOrderTime(iso: string): string {
  return new Intl.DateTimeFormat('es-MX', {
    timeZone: 'America/Mexico_City',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(iso));
}

/**
 * Money in pesos.
 *
 * @param cents - The amount in cents.
 * @returns For example «$283.50».
 */
export function formatOrderCents(cents: number): string {
  return formatCents(cents);
}

const ORDER_PROBLEMS: Readonly<Record<string, string>> = {
  insufficient_stock: 'Ya no alcanza la existencia de algunos productos. Ajusta las cantidades marcadas e intenta de nuevo.',
  product_unavailable: 'Algunos productos ya no están en la tienda. Quítalos del carrito e intenta de nuevo.',
  invalid_order: 'Revisa los datos del pedido: falta algo o está fuera de rango.',
  idempotency_conflict: 'El carrito cambió mientras se enviaba. Intenta de nuevo.',
  challenge_failed: 'No pudimos comprobar que no eres un robot. Intenta de nuevo.',
  too_many_requests: 'La tienda recibe muchos pedidos en este momento. Intenta de nuevo en unos minutos.',
  rate_limited: 'Hiciste muchos intentos seguidos. Espera unos minutos e intenta de nuevo.',
  storefront_not_found: 'Esta tienda ya no recibe pedidos.',
  order_not_found: 'No encontramos ese pedido.',
  empty_cart: 'Tu carrito está vacío.',
  unavailable: 'No pudimos comunicarnos con la tienda. Intenta de nuevo en unos minutos.',
};

/**
 * Explains to the buyer why an order was not placed.
 *
 * @param code - The `code` of the core's answer, or one of the panel.
 * @returns A sentence in Spanish.
 */
export function orderProblemMessage(code: string): string {
  return ORDER_PROBLEMS[code] ?? ORDER_PROBLEMS.unavailable!;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Checks what the buyer typed before it goes to the core, so a mistake is told at once.
 *
 * @param body - The order as the form built it.
 * @returns The order with its texts trimmed and the phone as digits, or the first field that is wrong.
 */
export function checkOrderBody(body: PlaceOrderBody): { ok: true; body: PlaceOrderBody } | { ok: false; field: string } {
  if (body.lines.length === 0 || body.lines.length > 30) {
    return { ok: false, field: 'lines' };
  }
  if (body.lines.some((line) => !UUID.test(line.productId) || !Number.isSafeInteger(line.quantityMilli) || line.quantityMilli <= 0)) {
    return { ok: false, field: 'lines' };
  }
  if (body.fulfilment !== 'pickup' && body.fulfilment !== 'delivery') {
    return { ok: false, field: 'fulfilment' };
  }
  const contactName = body.contactName.trim();
  if (contactName.length < 1 || contactName.length > 80) {
    return { ok: false, field: 'contactName' };
  }
  const contactPhone = body.contactPhone.replace(/\D/gu, '');
  if (contactPhone.length < 10 || contactPhone.length > 15) {
    return { ok: false, field: 'contactPhone' };
  }
  const email = body.contactEmail?.trim() || null;
  if (email !== null && (email.length > 120 || !/^[^\s@]+@[^\s@]+$/u.test(email))) {
    return { ok: false, field: 'contactEmail' };
  }
  const address = body.fulfilment === 'delivery' ? body.deliveryAddress?.trim() || null : null;
  if (body.fulfilment === 'delivery' && (address === null || address.length > 300)) {
    return { ok: false, field: 'deliveryAddress' };
  }
  const notes = body.notes?.trim() || null;
  if (notes !== null && notes.length > 500) {
    return { ok: false, field: 'notes' };
  }
  return {
    ok: true,
    body: { lines: body.lines, fulfilment: body.fulfilment, contactName, contactPhone, contactEmail: email, deliveryAddress: address, notes },
  };
}

const FIELD_MESSAGES: Readonly<Record<string, string>> = {
  lines: 'Tu carrito está vacío o tiene una cantidad que no se puede pedir.',
  fulfilment: 'Elige cómo quieres recibir tu pedido.',
  contactName: 'Escribe tu nombre.',
  contactPhone: 'Escribe un teléfono de 10 dígitos para que la tienda te contacte.',
  contactEmail: 'Revisa tu correo, o déjalo vacío.',
  deliveryAddress: 'Escribe la dirección de entrega.',
  notes: 'Las notas pueden tener hasta 500 letras.',
  quantityMilli: 'Una cantidad no se puede pedir: las piezas van enteras.',
  idempotencyKey: 'Recarga la página e intenta de nuevo.',
};

/**
 * Explains which field of the checkout is wrong.
 *
 * @param field - The field.
 * @returns A sentence in Spanish.
 */
export function orderFieldMessage(field: string): string {
  return FIELD_MESSAGES[field] ?? ORDER_PROBLEMS.invalid_order!;
}

/**
 * Asks the core how a storefront takes orders. The answer is the same for everyone, so it is not personal.
 *
 * @param coreApiUrl - The address of the core.
 * @param slug - The storefront.
 * @param fetcher - HTTP client; tests pass a fake.
 */
export function fetchCheckoutOptions(coreApiUrl: URL, slug: string, fetcher: typeof fetch = fetch): Promise<PortalResult<CheckoutOptions>> {
  return callPublicCore<CheckoutOptions>(coreApiUrl, `/public/storefronts/${encodeURIComponent(slug)}/checkout`, { method: 'GET' }, fetcher);
}

/**
 * Asks the core for a bot challenge for the checkout; the browser solves it.
 *
 * @param coreApiUrl - The address of the core.
 * @param slug - The storefront.
 * @param fetcher - HTTP client; tests pass a fake.
 */
export function fetchOrderChallenge(coreApiUrl: URL, slug: string, fetcher: typeof fetch = fetch): Promise<PortalResult<Challenge>> {
  return callPublicCore<Challenge>(coreApiUrl, `/public/storefronts/${encodeURIComponent(slug)}/orders/challenge`, { method: 'GET' }, fetcher);
}

/**
 * Places an order. The same `idempotencyKey` always answers with the same order, so a retry is safe.
 *
 * @param coreApiUrl - The address of the core.
 * @param slug - The storefront.
 * @param idempotencyKey - A UUIDv7 the browser keeps for this cart.
 * @param body - The lines and the contact data.
 * @param solved - The solved challenge.
 * @param fetcher - HTTP client; tests pass a fake.
 */
export async function placeOrder(
  coreApiUrl: URL,
  slug: string,
  idempotencyKey: string,
  body: PlaceOrderBody,
  solved: SolvedChallenge,
  fetcher: typeof fetch = fetch,
): Promise<PortalResult<PublicOrder>> {
  try {
    const response = await fetcher(new URL(`/public/storefronts/${encodeURIComponent(slug)}/orders`, coreApiUrl), {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey },
      body: JSON.stringify({ ...body, ...solved }),
      cache: 'no-store',
      signal: AbortSignal.timeout(30_000),
    });
    if (response.ok) {
      return { ok: true, value: (await response.json()) as PublicOrder };
    }
    return { ok: false, problem: orderProblemOf(await response.json().catch(() => ({}))) };
  } catch {
    return { ok: false, problem: { code: 'unavailable', fieldErrors: [], providerMessage: null } };
  }
}

/**
 * Reads a refusal of the checkout: the wrong field (`code: 'invalid'`) or the products without stock
 * (`code: 'product'`) travel as field errors, so the form can point at them.
 *
 * @param body - The problem the core answered.
 * @returns The refusal by its code.
 */
export function orderProblemOf(body: unknown): PortalProblem {
  const problem = (typeof body === 'object' && body !== null ? body : {}) as { code?: unknown; field?: unknown; productIds?: unknown };
  const fieldErrors: { field: string; code: string }[] = [];
  if (typeof problem.field === 'string') {
    fieldErrors.push({ field: problem.field, code: 'invalid' });
  }
  if (Array.isArray(problem.productIds)) {
    for (const id of problem.productIds) {
      if (typeof id === 'string') {
        fieldErrors.push({ field: id, code: 'product' });
      }
    }
  }
  return { code: typeof problem.code === 'string' ? problem.code : 'unavailable', fieldErrors, providerMessage: null };
}

/**
 * Reads an order for the buyer's page.
 *
 * @param coreApiUrl - The address of the core.
 * @param slug - The storefront.
 * @param orderId - The order.
 * @param fetcher - HTTP client; tests pass a fake.
 */
export function fetchPublicOrder(coreApiUrl: URL, slug: string, orderId: string, fetcher: typeof fetch = fetch): Promise<PortalResult<PublicOrder>> {
  return callPublicCore<PublicOrder>(
    coreApiUrl,
    `/public/storefronts/${encodeURIComponent(slug)}/orders/${encodeURIComponent(orderId)}`,
    { method: 'GET' },
    fetcher,
  );
}

/** A client of the owner's web order endpoints bound to one request's token. Server-side only. */
export interface WebOrdersApi {
  settings(): Promise<CoreResult<OrderSettings>>;
  saveSettings(settings: OrderSettings): Promise<CoreResult<OrderSettings>>;
  orders(status: OrderStatus | null, page: number): Promise<CoreResult<OrderSummary[]>>;
  order(orderId: string): Promise<CoreResult<OrderDetail>>;
  cancel(orderId: string): Promise<CoreResult<OrderDetail>>;
  sale(orderId: string): Promise<CoreResult<WebSale>>;
}

/**
 * Creates a client of `/storefront/orders` and `/storefront/order-settings`. Only the owner holds `storefront.manage`.
 *
 * @param config - Panel settings; only `coreApiUrl` is used.
 * @param accessToken - Access token of the session.
 * @param fetcher - HTTP client; tests pass a fake.
 */
export function createWebOrdersApi(config: PanelConfig, accessToken: string, fetcher: typeof fetch = fetch): WebOrdersApi {
  const call = createCoreCaller(config, accessToken, fetcher);
  return {
    settings() {
      return call<OrderSettings>('/storefront/order-settings');
    },
    saveSettings(settings) {
      return call<OrderSettings>('/storefront/order-settings', { method: 'PUT', body: JSON.stringify(settings) });
    },
    orders(status, page) {
      const params = new URLSearchParams({ page: String(page) });
      if (status) {
        params.set('status', status);
      }
      return call<OrderSummary[]>(`/storefront/orders?${params}`);
    },
    order(orderId) {
      return call<OrderDetail>(`/storefront/orders/${encodeURIComponent(orderId)}`);
    },
    cancel(orderId) {
      return call<OrderDetail>(`/storefront/orders/${encodeURIComponent(orderId)}/cancel`, { method: 'POST' });
    },
    sale(orderId) {
      return call<WebSale>(`/storefront/orders/${encodeURIComponent(orderId)}/sale`);
    },
  };
}

/** The field of the order settings form that is wrong. */
export type OrderSettingsField = 'reservationMinutes' | 'fulfilment' | 'deliveryFee' | 'deliveryArea';

/**
 * Reads the order settings form.
 *
 * @param form - `reservationMinutes`, `pickupEnabled`, `deliveryEnabled`, `deliveryFee` (pesos) and `deliveryArea`.
 * @returns The settings to send, or the first field that is wrong.
 */
export function readOrderSettingsForm(form: FormData): { ok: true; settings: OrderSettings } | { ok: false; field: OrderSettingsField } {
  const minutesText = String(form.get('reservationMinutes') ?? '').trim();
  const reservationMinutes = /^\d{1,4}$/.test(minutesText) ? Number(minutesText) : NaN;
  if (!(reservationMinutes >= 5 && reservationMinutes <= 1440)) {
    return { ok: false, field: 'reservationMinutes' };
  }
  const pickupEnabled = form.get('pickupEnabled') === 'on';
  const deliveryEnabled = form.get('deliveryEnabled') === 'on';
  if (!pickupEnabled && !deliveryEnabled) {
    return { ok: false, field: 'fulfilment' };
  }
  const feeText = String(form.get('deliveryFee') ?? '').trim() || '0';
  let deliveryFeeCents: number;
  try {
    deliveryFeeCents = parseCents(feeText.replace(/^\$/, ''));
  } catch {
    return { ok: false, field: 'deliveryFee' };
  }
  if (deliveryFeeCents < 0 || deliveryFeeCents > 10_000_000) {
    return { ok: false, field: 'deliveryFee' };
  }
  const area = String(form.get('deliveryArea') ?? '').trim();
  if (area.length > 200) {
    return { ok: false, field: 'deliveryArea' };
  }
  return { ok: true, settings: { reservationMinutes, pickupEnabled, deliveryEnabled, deliveryFeeCents, deliveryArea: area || null } };
}
