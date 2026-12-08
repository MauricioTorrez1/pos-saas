/**
 * The customers of the business at the register (F2-04, F2-05, ADR 0092): the rules of what can be saved, the privacy
 * notice the customer accepts, and the shapes the screen and the main process exchange. The core applies the same rules
 * in Java, so a customer saved here without internet is never refused when it is uploaded.
 */

import type { OwnerRefusalResult as OwnerRefusal } from './supplier-order';

/** The most characters of a name. */
export const MAX_CUSTOMER_NAME_LENGTH = 120;
/** The most characters of an e-mail. */
export const MAX_CUSTOMER_EMAIL_LENGTH = 254;
/** The most characters of the notes. */
export const MAX_CUSTOMER_NOTES_LENGTH = 500;
/** The most characters of the legal name, as the invoicing rules allow it. */
export const MAX_LEGAL_NAME_LENGTH = 254;
/** The name an erased customer keeps, so its old sales still read sensibly. */
export const ERASED_CUSTOMER_NAME = 'Cliente eliminado';

/** The privacy notice the register shows today. A new text gets a new number. */
export const PRIVACY_NOTICE_VERSION = 1;

/**
 * The short privacy notice (aviso de privacidad simplificado, LFPDPPP art. 15 and 17) the cashier shows or reads to the
 * customer before saving anything. The integral notice is the one the business publishes.
 */
export const PRIVACY_NOTICE_TEXT =
  'El negocio es responsable de los datos que nos das: nombre, teléfono y, si los pides, correo y datos fiscales. ' +
  'Los usamos solo para atenderte, registrar tus compras, emitir tus facturas y avisarte de tus pedidos y saldos. ' +
  'No los compartimos con nadie, salvo con el SAT y el proveedor de facturación cuando pides factura. ' +
  'Puedes pedir en el mostrador ver, corregir o borrar tus datos. El aviso integral está a tu disposición en el negocio.';

/** The fiscal data that an invoice needs. It is all or nothing. */
export interface CustomerFiscal {
  /** The RFC, in upper case. */
  readonly rfc: string;
  /** The name or company name exactly as the tax certificate says it. */
  readonly legalName: string;
  /** The SAT tax regime, three digits. */
  readonly taxRegime: string;
  /** The postal code of the tax address, five digits. */
  readonly postalCode: string;
  /** The SAT use of the CFDI, such as G03. */
  readonly cfdiUse: string;
}

/** A whole customer, as the owner sees it. */
export interface Customer {
  readonly id: string;
  readonly name: string;
  /** Digits only, with an optional leading +. */
  readonly phone: string | null;
  readonly email: string | null;
  readonly fiscal: CustomerFiscal | null;
  readonly notes: string | null;
  readonly isActive: boolean;
  readonly erased: boolean;
  readonly privacyNoticeVersion: number;
  readonly privacyAcceptedAt: string;
  readonly revision: number;
  /** What the customer may owe on credit, in cents; 0 means no credit (F2-09, ADR 0094). */
  readonly creditLimitCents: number;
}

/** What a search lists: enough to pick a customer at the counter, without the e-mail nor the fiscal data. */
export interface CustomerSummary {
  readonly id: string;
  readonly name: string;
  readonly phone: string | null;
  readonly isActive: boolean;
  /** Whether it has fiscal data, so the screen can say it can be invoiced. */
  readonly hasFiscal: boolean;
}

/** What the form collected. Texts may come with spaces; the rules clean them. */
export interface CustomerDraft {
  readonly name: string;
  readonly phone: string | null;
  readonly email: string | null;
  readonly fiscal: CustomerFiscal | null;
  readonly notes: string | null;
  readonly isActive: boolean;
}

/** A broken rule, by field, with a code the screen turns into words. */
export interface CustomerFieldError {
  readonly field: string;
  readonly code: string;
}

/** Saves a new customer, or changes one when it names the id and the revision it saw. */
export interface SaveCustomerRequest extends CustomerDraft {
  /** The customer to change; absent to add one. */
  readonly customerId?: string;
  /** The revision the screen saw; needed to change one. */
  readonly expectedRevision?: number;
  /** Whether the customer accepted the privacy notice; needed to add one. */
  readonly privacyAccepted?: boolean;
  /** The PIN of an owner, when a cashier changes a customer. */
  readonly ownerPin?: string;
}

/** What saving a customer answered. */
export type SaveCustomerResult =
  | { readonly status: 'saved'; readonly customer: Customer }
  | { readonly status: 'unchanged'; readonly customer: Customer }
  | { readonly status: 'invalid'; readonly errors: readonly CustomerFieldError[] }
  | { readonly status: 'privacy_required' }
  | { readonly status: 'not_found' }
  | { readonly status: 'erased' }
  | { readonly status: 'stale'; readonly customer: Customer }
  | OwnerRefusal;

/** Reads a whole customer; a cashier needs the PIN of an owner. */
export interface ReadCustomerRequest {
  readonly customerId: string;
  readonly ownerPin?: string;
}

/** What reading a whole customer answered. */
export type ReadCustomerResult =
  | { readonly status: 'found'; readonly customer: Customer; readonly history: readonly CustomerHistoryEntry[] }
  | { readonly status: 'not_found' }
  | OwnerRefusal;

/** Erases the personal data of a customer who asked for it. It cannot be undone. */
export interface EraseCustomerRequest {
  readonly customerId: string;
  readonly expectedRevision: number;
  readonly ownerPin?: string;
}

/** What erasing a customer answered. */
export type EraseCustomerResult =
  | { readonly status: 'erased'; readonly customer: Customer }
  | { readonly status: 'not_found' }
  | { readonly status: 'already_erased' }
  | { readonly status: 'stale'; readonly customer: Customer }
  | OwnerRefusal;

/** One entry of what a customer did at this register, newest first (F2-05). */
export interface CustomerHistoryEntry {
  readonly kind: 'sale' | 'return' | 'quote';
  readonly id: string;
  readonly folio: number;
  readonly at: string;
  readonly totalCents: number;
}

/** The API the screen calls, exposed by the preload script. */
export interface CustomersApi {
  search(query: string, includeInactive: boolean): Promise<CustomerSummary[]>;
  summary(customerId: string): Promise<CustomerSummary | null>;
  read(request: ReadCustomerRequest): Promise<ReadCustomerResult>;
  save(request: SaveCustomerRequest): Promise<SaveCustomerResult>;
  erase(request: EraseCustomerRequest): Promise<EraseCustomerResult>;
}

const PHONE = /^\+?[0-9]{7,15}$/;
const PHONE_SEPARATORS = /[\s().-]/g;
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const RFC = /^([A-ZÑ&]{3,4})(\d{2})(\d{2})(\d{2})([A-Z0-9]{3})$/;
const POSTAL_CODE = /^\d{5}$/;
const GENERIC_RFC = new Set(['XAXX010101000', 'XEXX010101000']);
const NATURAL_REGIMES = new Set(['605', '606', '607', '608', '610', '611', '612', '614', '615', '616', '621', '625', '626']);
const COMPANY_REGIMES = new Set(['601', '603', '610', '620', '622', '623', '624', '626']);
const GENERAL_USES = new Set(['G01', 'G02', 'G03', 'I01', 'I02', 'I03', 'I04', 'I05', 'I06', 'I07', 'I08', 'S01', 'CP01']);
const PERSONAL_USES = new Set(['D01', 'D02', 'D03', 'D04', 'D05', 'D06', 'D07', 'D08', 'D09', 'D10']);

/** The SAT tax regimes a customer can have, with the words the screen shows. */
export const TAX_REGIMES: readonly { readonly code: string; readonly label: string }[] = [
  { code: '601', label: 'General de Ley Personas Morales' },
  { code: '603', label: 'Personas Morales con Fines no Lucrativos' },
  { code: '605', label: 'Sueldos y Salarios' },
  { code: '606', label: 'Arrendamiento' },
  { code: '607', label: 'Enajenación o Adquisición de Bienes' },
  { code: '608', label: 'Demás ingresos' },
  { code: '610', label: 'Residentes en el Extranjero' },
  { code: '611', label: 'Dividendos' },
  { code: '612', label: 'Actividades Empresariales y Profesionales' },
  { code: '614', label: 'Ingresos por intereses' },
  { code: '615', label: 'Obtención de premios' },
  { code: '616', label: 'Sin obligaciones fiscales' },
  { code: '620', label: 'Sociedades Cooperativas de Producción' },
  { code: '621', label: 'Incorporación Fiscal' },
  { code: '622', label: 'Actividades Agrícolas, Ganaderas, Silvícolas y Pesqueras' },
  { code: '623', label: 'Opcional para Grupos de Sociedades' },
  { code: '624', label: 'Coordinados' },
  { code: '625', label: 'Plataformas Tecnológicas' },
  { code: '626', label: 'Régimen Simplificado de Confianza' },
];

/** The SAT uses of a CFDI a customer can ask for, with the words the screen shows. */
export const CFDI_USES: readonly { readonly code: string; readonly label: string }[] = [
  { code: 'G01', label: 'Adquisición de mercancías' },
  { code: 'G03', label: 'Gastos en general' },
  { code: 'I01', label: 'Construcciones' },
  { code: 'I08', label: 'Otra maquinaria y equipo' },
  { code: 'S01', label: 'Sin efectos fiscales' },
  { code: 'CP01', label: 'Pagos' },
];

/**
 * Turns a typed phone into the digits that are stored: spaces, dashes, dots and parentheses go away.
 *
 * @param typed the phone as typed, or null
 * @returns the digits with an optional leading +, or null when nothing was typed
 */
export function normalizePhone(typed: string | null): string | null {
  const text = blankToNull(typed);
  return text === null ? null : text.replace(PHONE_SEPARATORS, '');
}

/**
 * Cleans a draft and checks every rule, the same ones the core checks.
 *
 * @param draft what the form collected
 * @returns the draft as it is stored (trimmed, the phone with digits only, the RFC in upper case, empty texts as null) and
 *   every broken rule; the draft is only meaningful when there are none
 */
export function cleanCustomer(draft: CustomerDraft): { readonly draft: CustomerDraft; readonly errors: CustomerFieldError[] } {
  const errors: CustomerFieldError[] = [];
  const name = blankToNull(draft.name) ?? '';
  if (name === '') {
    errors.push({ field: 'name', code: 'required' });
  } else if ([...name].length > MAX_CUSTOMER_NAME_LENGTH) {
    errors.push({ field: 'name', code: 'too_long' });
  }
  const phone = normalizePhone(draft.phone);
  if (phone !== null && !PHONE.test(phone)) {
    errors.push({ field: 'phone', code: 'invalid_format' });
  }
  const email = blankToNull(draft.email);
  if (email !== null && (email.length > MAX_CUSTOMER_EMAIL_LENGTH || !EMAIL.test(email))) {
    errors.push({ field: 'email', code: 'invalid_format' });
  }
  const notes = blankToNull(draft.notes);
  if (notes !== null && [...notes].length > MAX_CUSTOMER_NOTES_LENGTH) {
    errors.push({ field: 'notes', code: 'too_long' });
  }
  const fiscal = cleanFiscal(draft.fiscal, errors);
  return { draft: { name, phone, email, fiscal, notes, isActive: draft.isActive }, errors };
}

function cleanFiscal(typed: CustomerFiscal | null, errors: CustomerFieldError[]): CustomerFiscal | null {
  if (typed === null) {
    return null;
  }
  const fiscal: CustomerFiscal = {
    rfc: (blankToNull(typed.rfc) ?? '').toUpperCase(),
    legalName: blankToNull(typed.legalName) ?? '',
    taxRegime: blankToNull(typed.taxRegime) ?? '',
    postalCode: blankToNull(typed.postalCode) ?? '',
    cfdiUse: (blankToNull(typed.cfdiUse) ?? '').toUpperCase(),
  };
  if (Object.values(fiscal).every((value) => value === '')) {
    return null;
  }
  if (fiscal.legalName === '') {
    errors.push({ field: 'fiscal.legalName', code: 'required' });
  } else if (fiscal.legalName.length > MAX_LEGAL_NAME_LENGTH) {
    errors.push({ field: 'fiscal.legalName', code: 'too_long' });
  }
  const company = checkRfc(fiscal.rfc, errors);
  checkRegime(fiscal.taxRegime, company, errors);
  checkUse(fiscal.cfdiUse, fiscal.taxRegime, company, errors);
  if (fiscal.postalCode === '') {
    errors.push({ field: 'fiscal.postalCode', code: 'required' });
  } else if (!POSTAL_CODE.test(fiscal.postalCode)) {
    errors.push({ field: 'fiscal.postalCode', code: 'invalid_format' });
  }
  return fiscal;
}

/** @returns true for a company, false for a natural person, null when the RFC is not valid */
function checkRfc(rfc: string, errors: CustomerFieldError[]): boolean | null {
  if (rfc === '') {
    errors.push({ field: 'fiscal.rfc', code: 'required' });
    return null;
  }
  const match = RFC.exec(rfc);
  if (match === null || !validRfcDate(Number(match[2]), Number(match[3]), Number(match[4]))) {
    errors.push({ field: 'fiscal.rfc', code: 'invalid_format' });
    return null;
  }
  if (GENERIC_RFC.has(rfc)) {
    errors.push({ field: 'fiscal.rfc', code: 'generic_rfc_not_allowed' });
    return null;
  }
  return match[1]!.length === 3;
}

/** The RFC carries a date with a two-digit year; it is valid if the day exists in the 2000s or in the 1900s. */
function validRfcDate(year: number, month: number, day: number): boolean {
  return [2000, 1900].some((century) => {
    const date = new Date(Date.UTC(century + year, month - 1, day));
    return date.getUTCFullYear() === century + year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
  });
}

function checkRegime(regime: string, company: boolean | null, errors: CustomerFieldError[]): void {
  if (regime === '') {
    errors.push({ field: 'fiscal.taxRegime', code: 'required' });
  } else if (!NATURAL_REGIMES.has(regime) && !COMPANY_REGIMES.has(regime)) {
    errors.push({ field: 'fiscal.taxRegime', code: 'unknown_regime' });
  } else if (company !== null && !(company ? COMPANY_REGIMES : NATURAL_REGIMES).has(regime)) {
    errors.push({ field: 'fiscal.taxRegime', code: 'regime_does_not_fit_taxpayer_type' });
  }
}

function checkUse(use: string, regime: string, company: boolean | null, errors: CustomerFieldError[]): void {
  const personal = PERSONAL_USES.has(use);
  if (use === '') {
    errors.push({ field: 'fiscal.cfdiUse', code: 'required' });
  } else if (!GENERAL_USES.has(use) && !personal && use !== 'CN01') {
    errors.push({ field: 'fiscal.cfdiUse', code: 'unknown_cfdi_use' });
  } else if (personal && company === true) {
    errors.push({ field: 'fiscal.cfdiUse', code: 'use_does_not_fit_taxpayer_type' });
  } else if (use === 'CN01' && regime !== '605') {
    errors.push({ field: 'fiscal.cfdiUse', code: 'use_does_not_fit_regime' });
  }
}

/**
 * Says in words what a broken rule means, for the form.
 *
 * @param error the broken rule
 * @returns a short sentence in Spanish
 */
export function describeCustomerError(error: CustomerFieldError): string {
  const field = FIELD_WORDS[error.field] ?? 'Un dato';
  const problem = PROBLEM_WORDS[error.code] ?? 'no es válido';
  return `${field}: ${problem}.`;
}

const FIELD_WORDS: Readonly<Record<string, string>> = {
  name: 'El nombre',
  phone: 'El teléfono',
  email: 'El correo',
  notes: 'Las notas',
  'fiscal.rfc': 'El RFC',
  'fiscal.legalName': 'La razón social',
  'fiscal.taxRegime': 'El régimen fiscal',
  'fiscal.postalCode': 'El código postal fiscal',
  'fiscal.cfdiUse': 'El uso del CFDI',
};

const PROBLEM_WORDS: Readonly<Record<string, string>> = {
  required: 'falta',
  too_long: 'es demasiado largo',
  invalid_format: 'no tiene el formato correcto',
  generic_rfc_not_allowed: 'el RFC genérico no se guarda en un cliente',
  unknown_regime: 'no está en el catálogo del SAT',
  regime_does_not_fit_taxpayer_type: 'no corresponde a una persona física o moral según el RFC',
  unknown_cfdi_use: 'no está en el catálogo del SAT',
  use_does_not_fit_taxpayer_type: 'las deducciones personales son solo de personas físicas',
  use_does_not_fit_regime: 'CN01 es solo para el régimen 605',
};

function blankToNull(value: string | null | undefined): string | null {
  const text = value?.trim() ?? '';
  return text === '' ? null : text;
}

/**
 * Makes a name searchable: lower case, without accents and with one space between words, so "José" is found as "jose".
 *
 * @param text a name or what was typed in the search
 * @returns the key to compare
 */
export function customerSearchKey(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/gu, '')
    .toLowerCase()
    .replace(/\s+/gu, ' ')
    .trim();
}

/** The channels of the bridge of the customers. */
export const CUSTOMER_CHANNELS = {
  search: 'customers:search',
  summary: 'customers:summary',
  read: 'customers:read',
  save: 'customers:save',
  erase: 'customers:erase',
} as const;
