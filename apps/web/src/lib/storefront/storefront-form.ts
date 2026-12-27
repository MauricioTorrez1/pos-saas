import { FixedWindowLimiter } from '../self-invoice/rate-limit';
import type { Publication, StorefrontSettings } from './storefront-api';
import { isStorefrontSlug } from './storefront';

const UNITS = /^(\d{1,7})(?:\.(\d{1,3}))?$/;
const MILLI_PER_UNIT = 1000;

/**
 * Reads an amount of units typed by the owner, such as «2» or «0.5», as thousandths of the base unit.
 *
 * @param text - What the owner typed; a comma works as the decimal point.
 * @returns The amount in thousandths, or `null` when it is not a number of units with up to 3 decimals.
 */
export function parseUnitsToMilli(text: string): number | null {
  const match = UNITS.exec(text.trim().replace(',', '.'));
  if (!match) {
    return null;
  }
  const decimals = (match[2] ?? '').padEnd(3, '0');
  return Number(match[1]) * MILLI_PER_UNIT + Number(decimals);
}

/**
 * Shows thousandths of a unit as the owner typed them: 2000 is «2» and 500 is «0.5».
 *
 * @param milli - The amount in thousandths.
 * @returns The amount without trailing zeros.
 */
export function milliToUnitsText(milli: number): string {
  const whole = Math.trunc(milli / MILLI_PER_UNIT);
  const fraction = String(milli % MILLI_PER_UNIT).padStart(3, '0').replace(/0+$/, '');
  return fraction ? `${whole}.${fraction}` : String(whole);
}

function text(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === 'string' ? value.trim() : '';
}

/** The field of the settings form that is wrong. */
export type SettingsField = 'slug' | 'displayName' | 'description' | 'safetyMargin' | 'lowStock';

/**
 * Reads the settings form of the storefront.
 *
 * @param form - `slug`, `displayName`, `description`, `enabled`, `safetyMargin` and `lowStock` (in units).
 * @returns The settings to send, or the first field that is wrong.
 */
export function readSettingsForm(form: FormData): { ok: true; settings: StorefrontSettings } | { ok: false; field: SettingsField } {
  const slug = text(form, 'slug').toLowerCase();
  if (!isStorefrontSlug(slug)) {
    return { ok: false, field: 'slug' };
  }
  const displayName = text(form, 'displayName');
  if (displayName.length < 1 || displayName.length > 80) {
    return { ok: false, field: 'displayName' };
  }
  const description = text(form, 'description');
  if (description.length > 300) {
    return { ok: false, field: 'description' };
  }
  const safetyMarginMilli = parseUnitsToMilli(text(form, 'safetyMargin') || '0');
  if (safetyMarginMilli === null) {
    return { ok: false, field: 'safetyMargin' };
  }
  const lowStockMilli = parseUnitsToMilli(text(form, 'lowStock') || '0');
  if (lowStockMilli === null) {
    return { ok: false, field: 'lowStock' };
  }
  return {
    ok: true,
    settings: {
      slug,
      displayName,
      description: description || null,
      enabled: form.get('enabled') === 'on',
      safetyMarginMilli,
      lowStockMilli,
    },
  };
}

/** The field of a product form that is wrong. */
export type PublicationField = 'category' | 'description' | 'imageUrl' | 'safetyMargin';

/**
 * Tells whether an image address may be shown: https with a host, and nothing that could leave an HTML attribute.
 * The core checks it again.
 *
 * @param url - The address the owner pasted.
 * @returns Whether it is acceptable.
 */
export function isAcceptableImageUrl(url: string): boolean {
  if (url.length > 500 || !/^https:\/\/[^\s"'<>]+$/.test(url)) {
    return false;
  }
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && parsed.hostname !== '' && parsed.username === '' && parsed.password === '';
  } catch {
    return false;
  }
}

/**
 * Reads the storefront fields of a product.
 *
 * @param form - `category`, `description`, `imageUrl` and `safetyMargin` (in units; empty uses the storefront's).
 * @returns The fields to send, or the first field that is wrong.
 */
export function readPublicationForm(form: FormData): { ok: true; publication: Publication } | { ok: false; field: PublicationField } {
  const category = text(form, 'category');
  if (category.length > 60) {
    return { ok: false, field: 'category' };
  }
  const description = text(form, 'description');
  if (description.length > 1000) {
    return { ok: false, field: 'description' };
  }
  const imageUrl = text(form, 'imageUrl');
  if (imageUrl && !isAcceptableImageUrl(imageUrl)) {
    return { ok: false, field: 'imageUrl' };
  }
  const marginText = text(form, 'safetyMargin');
  const safetyMarginMilli = marginText ? parseUnitsToMilli(marginText) : null;
  if (marginText && safetyMarginMilli === null) {
    return { ok: false, field: 'safetyMargin' };
  }
  return {
    ok: true,
    publication: {
      category: category || null,
      description: description || null,
      imageUrl: imageUrl || null,
      safetyMarginMilli,
    },
  };
}

/** Why a change of the storefront failed, as the screen explains it. */
export type StorefrontFailure = SettingsField | PublicationField | 'slug_taken' | 'not_found' | 'forbidden' | 'unavailable' | 'invalid';

const FAILURE_TEXTS: Record<StorefrontFailure, string> = {
  slug: 'La dirección debe tener de 3 a 40 letras minúsculas, números o guiones, sin guiones al principio, al final ni dobles.',
  displayName: 'Escribe el nombre de la tienda (hasta 80 caracteres).',
  description: 'La descripción es demasiado larga.',
  safetyMargin: 'El margen debe ser un número de piezas, metros o kilos, con hasta 3 decimales.',
  lowStock: '«Pocas piezas» debe ser un número de unidades con hasta 3 decimales.',
  category: 'La categoría puede tener hasta 60 caracteres.',
  imageUrl: 'La foto debe ser una dirección que empiece con https:// y no tenga espacios ni comillas.',
  slug_taken: 'Otro negocio ya usa esa dirección. Elige otra.',
  not_found: 'Ese producto ya no está en el catálogo.',
  forbidden: 'Solo el dueño puede cambiar la tienda en línea.',
  unavailable: 'No pudimos comunicarnos con el sistema. Intenta de nuevo en unos minutos.',
  invalid: 'Revisa los datos e intenta de nuevo.',
};

/**
 * Maps an answer of the core to a failure the screen explains.
 *
 * @param status - HTTP status, or 0 when the core did not answer.
 * @param problem - The problem body.
 * @returns The failure.
 */
export function storefrontFailureOf(status: number, problem: Record<string, unknown>): StorefrontFailure {
  if (status === 0 || status >= 500) {
    return 'unavailable';
  }
  if (status === 409) {
    return 'slug_taken';
  }
  if (status === 404) {
    return 'not_found';
  }
  if (status === 403) {
    return 'forbidden';
  }
  const field = problem.field;
  if (field === 'safetyMarginMilli') {
    return 'safetyMargin';
  }
  if (field === 'lowStockMilli') {
    return 'lowStock';
  }
  if (typeof field === 'string' && field in FAILURE_TEXTS) {
    return field as StorefrontFailure;
  }
  return 'invalid';
}

/**
 * The text of a failure.
 *
 * @param failure - The failure, as it travels in the address of the screen.
 * @returns The sentence to show, or `null` for an unknown failure.
 */
export function storefrontFailureText(failure: string | undefined): string | null {
  return failure && failure in FAILURE_TEXTS ? FAILURE_TEXTS[failure as StorefrontFailure] : null;
}

/**
 * Visits per address to the public storefront pages (ADR 0155): a person browses a few pages a minute, a robot
 * hundreds. The core keeps its own limits; this one is per visitor, which only the panel sees.
 */
export const storefrontVisits = new FixedWindowLimiter(120, 60_000);
