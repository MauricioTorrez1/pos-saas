/**
 * The fiscal data a buyer types in the self-invoicing portal (F2-01, ADR 0085) and the SAT rules it must follow
 * (CFDI 4.0). The core checks the same rules again (`FiscalDataValidator`); this copy only lets the page point at a
 * mistake before anything is sent.
 */

/** Fiscal data of the receiver, as typed. */
export interface ReceiverInput {
  legalName: string;
  taxId: string;
  taxRegime: string;
  cfdiUse: string;
  zipCode: string;
  email: string;
}

export type ReceiverField = keyof ReceiverInput;

/** A SAT catalog entry: its key and the name a person reads. */
export interface CatalogEntry {
  code: string;
  label: string;
}

/** c_RegimenFiscal entries a buyer of a hardware store can have. */
export const TAX_REGIMES: readonly CatalogEntry[] = [
  { code: '601', label: '601 General de Ley Personas Morales' },
  { code: '603', label: '603 Personas Morales con Fines no Lucrativos' },
  { code: '605', label: '605 Sueldos y Salarios e Ingresos Asimilados a Salarios' },
  { code: '606', label: '606 Arrendamiento' },
  { code: '607', label: '607 Régimen de Enajenación o Adquisición de Bienes' },
  { code: '608', label: '608 Demás ingresos' },
  { code: '610', label: '610 Residentes en el Extranjero sin Establecimiento Permanente en México' },
  { code: '611', label: '611 Ingresos por Dividendos (socios y accionistas)' },
  { code: '612', label: '612 Personas Físicas con Actividades Empresariales y Profesionales' },
  { code: '614', label: '614 Ingresos por intereses' },
  { code: '615', label: '615 Régimen de los ingresos por obtención de premios' },
  { code: '616', label: '616 Sin obligaciones fiscales' },
  { code: '620', label: '620 Sociedades Cooperativas de Producción' },
  { code: '621', label: '621 Incorporación Fiscal' },
  { code: '622', label: '622 Actividades Agrícolas, Ganaderas, Silvícolas y Pesqueras' },
  { code: '623', label: '623 Opcional para Grupos de Sociedades' },
  { code: '624', label: '624 Coordinados' },
  { code: '625', label: '625 Actividades Empresariales con ingresos a través de Plataformas Tecnológicas' },
  { code: '626', label: '626 Régimen Simplificado de Confianza' },
];

/** c_UsoCFDI entries that make sense for a purchase in a store. */
export const CFDI_USES: readonly CatalogEntry[] = [
  { code: 'G03', label: 'G03 Gastos en general' },
  { code: 'G01', label: 'G01 Adquisición de mercancías' },
  { code: 'I01', label: 'I01 Construcciones' },
  { code: 'I02', label: 'I02 Mobiliario y equipo de oficina por inversiones' },
  { code: 'I08', label: 'I08 Otra maquinaria y equipo' },
  { code: 'D02', label: 'D02 Gastos médicos por incapacidad o discapacidad' },
  { code: 'S01', label: 'S01 Sin efectos fiscales' },
];

const RFC = /^([A-ZÑ&]{3,4})(\d{2})(\d{2})(\d{2})([A-Z0-9]{3})$/u;
const ZIP = /^\d{5}$/u;
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/u;
const GENERIC_RFC = new Set(['XAXX010101000', 'XEXX010101000']);
const NATURAL_REGIMES = new Set(['605', '606', '607', '608', '610', '611', '612', '614', '615', '616', '621', '625', '626']);
const COMPANY_REGIMES = new Set(['601', '603', '610', '620', '622', '623', '624', '626']);
const PERSONAL_USES = /^D(0[1-9]|10)$/u;
const MAX_LEGAL_NAME = 254;

/**
 * Normalizes what was typed the way the SAT reads it: RFC and use in capitals, the name without double spaces.
 *
 * @param input the fiscal data as typed
 * @returns the same data, trimmed and in capitals where the SAT expects them
 */
export function normalizeReceiver(input: ReceiverInput): ReceiverInput {
  return {
    legalName: input.legalName.trim().replace(/\s+/gu, ' ').toUpperCase(),
    taxId: input.taxId.trim().toUpperCase(),
    taxRegime: input.taxRegime.trim(),
    cfdiUse: input.cfdiUse.trim().toUpperCase(),
    zipCode: input.zipCode.trim(),
    email: input.email.trim(),
  };
}

function isValidRfcDate(year: string, month: string, day: string): boolean {
  const monthNumber = Number(month);
  const dayNumber = Number(day);
  if (monthNumber < 1 || monthNumber > 12 || dayNumber < 1) {
    return false;
  }
  // 1900 + year and 2000 + year are both possible: the date is valid if it exists in either century.
  return [1900, 2000].some((century) => dayNumber <= new Date(Date.UTC(century + Number(year), monthNumber, 0)).getUTCDate());
}

/**
 * Tells whether an RFC is a 12-letter one (a company) or a 13-letter one (a person), or neither.
 *
 * @param taxId the RFC in capitals
 * @returns `company`, `person`, or null when it is not a valid RFC
 */
export function rfcKind(taxId: string): 'company' | 'person' | null {
  const match = RFC.exec(taxId);
  if (!match || !isValidRfcDate(match[2]!, match[3]!, match[4]!)) {
    return null;
  }
  return match[1]!.length === 3 ? 'company' : 'person';
}

/**
 * Checks the fiscal data against the SAT rules the portal can check without the SAT.
 *
 * @param input the fiscal data, already normalized
 * @returns a message per field with a mistake; empty when everything looks right
 */
export function validateReceiver(input: ReceiverInput): Partial<Record<ReceiverField, string>> {
  const errors: Partial<Record<ReceiverField, string>> = {};
  if (input.legalName === '') {
    errors.legalName = 'Escribe tu nombre o razón social como aparece en tu constancia de situación fiscal.';
  } else if (input.legalName.length > MAX_LEGAL_NAME) {
    errors.legalName = 'El nombre es demasiado largo.';
  }
  const kind = rfcKind(input.taxId);
  if (input.taxId === '') {
    errors.taxId = 'Escribe tu RFC.';
  } else if (GENERIC_RFC.has(input.taxId)) {
    errors.taxId = 'El RFC genérico no sirve para una factura a tu nombre.';
  } else if (kind === null) {
    errors.taxId = 'El RFC no es válido: son 12 caracteres para empresas o 13 para personas.';
  }
  if (input.taxRegime === '') {
    errors.taxRegime = 'Elige tu régimen fiscal.';
  } else if (kind !== null && !(kind === 'company' ? COMPANY_REGIMES : NATURAL_REGIMES).has(input.taxRegime)) {
    errors.taxRegime = kind === 'company' ? 'Ese régimen es de personas físicas.' : 'Ese régimen es de empresas.';
  }
  if (input.cfdiUse === '') {
    errors.cfdiUse = 'Elige el uso del CFDI.';
  } else if (kind === 'company' && PERSONAL_USES.test(input.cfdiUse)) {
    errors.cfdiUse = 'Las deducciones personales son solo para personas físicas.';
  }
  if (!ZIP.test(input.zipCode)) {
    errors.zipCode = 'El código postal fiscal son 5 dígitos.';
  }
  if (input.email !== '' && !EMAIL.test(input.email)) {
    errors.email = 'El correo no es válido.';
  }
  return errors;
}
