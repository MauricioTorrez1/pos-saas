import type { Challenge } from '@/lib/self-invoice/proof-of-work';
import { callPublicCore, type PortalResult, type SolvedChallenge } from '@/lib/self-invoice/portal-api';

/** The kinds of business the sign-up offers (ADR 0156), as the core names them. */
export type BusinessType = 'hardware' | 'ice_cream' | 'other';

/** The business types in the order the page shows them, with their Spanish names. */
export const BUSINESS_TYPES: readonly { type: BusinessType; label: string; hint: string }[] = [
  { type: 'hardware', label: 'Ferretería o tlapalería', hint: 'Venta por pieza, metro, kilo y litro; compras y reparaciones.' },
  { type: 'ice_cream', label: 'Heladería o nevería', hint: 'Recetas, extras y toppings; venta por pieza, kilo y litro.' },
  { type: 'other', label: 'Otro giro', hint: 'Empieza con lo básico y ajústalo después.' },
];

/** What the visitor fills in. */
export interface SignupForm {
  ownerName: string;
  email: string;
  businessName: string;
  slug: string;
  rfc: string | null;
  businessType: BusinessType;
}

/** What the core answers to a sign-up. */
export interface SignupResult {
  tenantId: string;
  slug: string;
  replayed: boolean;
}

const MAX_NAME = 80;
const MAX_EMAIL = 254;
const SLUG = /^[a-z0-9][a-z0-9-]{1,38}[a-z0-9]$/u;
const RFC = /^[A-ZÑ&]{3,4}[0-9]{6}[A-Z0-9]{3}$/u;
const EMAIL = /^[^@\s]{1,64}@[^@\s]{1,255}\.[^@\s]{2,63}$/u;
const RESERVED = new Set(['admin', 'alta', 'api', 'app', 'auth', 'ayuda', 'blog', 'factura', 'help', 'login', 'mail', 'panel',
  'pos', 'reparacion', 'soporte', 'status', 'support', 'tienda', 'www']);

/**
 * Suggests the short address of a business from its name: lower case, no accents, words joined by single dashes, at most
 * 40 characters. The visitor can change it.
 *
 * @param name the name of the business, such as «Heladería La Michoacana»
 * @returns the suggestion, such as `heladeria-la-michoacana`; empty when the name has no letters or digits
 */
export function suggestSlug(name: string): string {
  return name
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, '-')
    .replace(/^-+|-+$/gu, '')
    .slice(0, 40)
    .replace(/-+$/u, '');
}

/**
 * Tells whether a short address can be used: 3 to 40 lowercase letters, digits or single dashes, not starting or ending
 * with a dash and not reserved. The core checks the same and whether another business has it.
 *
 * @param slug the address
 * @returns whether it has the right form
 */
export function isValidSlug(slug: string): boolean {
  return SLUG.test(slug) && !slug.includes('--') && !RESERVED.has(slug);
}

/**
 * Reads and checks the sign-up form before anything is sent.
 *
 * @param values the raw values of the form
 * @returns the form, or the Spanish text of the first problem
 */
export function readSignupForm(values: Record<string, string>): { form: SignupForm } | { problem: string } {
  const ownerName = (values.ownerName ?? '').trim();
  const email = (values.email ?? '').trim().toLowerCase();
  const businessName = (values.businessName ?? '').trim();
  const slug = (values.slug ?? '').trim().toLowerCase();
  const rfcText = (values.rfc ?? '').trim().toUpperCase();
  const businessType = BUSINESS_TYPES.find((option) => option.type === values.businessType)?.type;
  if (ownerName.length === 0 || ownerName.length > MAX_NAME) {
    return { problem: 'Escribe tu nombre (hasta 80 letras).' };
  }
  if (email.length > MAX_EMAIL || !EMAIL.test(email)) {
    return { problem: 'Escribe un correo válido: ahí te llega el enlace para crear tu contraseña.' };
  }
  if (businessName.length === 0 || businessName.length > MAX_NAME) {
    return { problem: 'Escribe el nombre de tu negocio (hasta 80 letras).' };
  }
  if (!isValidSlug(slug)) {
    return { problem: 'La dirección lleva de 3 a 40 minúsculas, números o guiones, sin guion al inicio ni al final.' };
  }
  if (rfcText !== '' && !RFC.test(rfcText)) {
    return { problem: 'El RFC no tiene el formato del SAT. Puedes dejarlo vacío y agregarlo después.' };
  }
  if (businessType === undefined) {
    return { problem: 'Elige el giro de tu negocio.' };
  }
  return { form: { ownerName, email, businessName, slug, rfc: rfcText === '' ? null : rfcText, businessType } };
}

/**
 * Says why a sign-up failed, in Spanish. The core's own text is never shown.
 *
 * @param code the `code` of the refusal
 * @returns what to tell the visitor
 */
export function signupProblemMessage(code: string): string {
  switch (code) {
    case 'slug_taken':
      return 'Otro negocio ya usa esa dirección. Elige otra.';
    case 'account_exists':
      return 'Ese correo ya tiene una cuenta. Inicia sesión con él.';
    case 'challenge_failed':
      return 'No pudimos verificar que no eres un robot. Intenta de nuevo.';
    case 'too_many_attempts':
    case 'rate_limited':
      return 'Se hicieron demasiados intentos. Espera un rato e intenta de nuevo.';
    case 'idempotency_conflict':
      return 'Recarga la página y vuelve a intentar.';
    case 'invalid_request':
      return 'Revisa los datos: alguno no es válido.';
    case 'signup_not_configured':
      return 'El alta de negocios todavía no está disponible. Escríbenos para darte de alta.';
    default:
      return 'No pudimos comunicarnos con el sistema. Intenta de nuevo en unos minutos.';
  }
}

/**
 * Asks the core for a bot challenge for the sign-up.
 *
 * @param coreApiUrl the address of the core
 * @param fetcher HTTP client; tests pass a fake
 */
export function fetchSignupChallenge(coreApiUrl: URL, fetcher: typeof fetch = fetch): Promise<PortalResult<Challenge>> {
  return callPublicCore<Challenge>(coreApiUrl, '/public/signup/challenge', { method: 'GET' }, fetcher);
}

/**
 * Creates the business. The key, chosen when the page opened, makes a second click find the same business.
 *
 * @param coreApiUrl the address of the core
 * @param idempotencyKey a UUIDv7
 * @param form the checked form
 * @param solved the solved challenge
 * @param fetcher HTTP client; tests pass a fake
 */
export function submitSignup(
  coreApiUrl: URL,
  idempotencyKey: string,
  form: SignupForm,
  solved: SolvedChallenge,
  fetcher: typeof fetch = fetch,
): Promise<PortalResult<SignupResult>> {
  return callPublicCore<SignupResult>(
    coreApiUrl,
    '/public/signup',
    { method: 'POST', headers: { 'Idempotency-Key': idempotencyKey }, body: JSON.stringify({ ...form, ...solved }) },
    fetcher,
  );
}
