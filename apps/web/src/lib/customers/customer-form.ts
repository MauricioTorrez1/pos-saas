import type { CoreResult } from '../catalog/core-api';
import type { CustomerFormState, CustomerRequest } from './types';

/** The privacy notice the panel shows before a customer is saved (LFPDPPP). It matches the one of the registers. */
export const PRIVACY_NOTICE_TEXT =
  'El negocio es responsable de los datos que nos das: nombre, teléfono y, si los pides, correo y datos fiscales. ' +
  'Los usamos solo para atenderte, registrar tus compras, emitir tus facturas y avisarte de tus pedidos y saldos. ' +
  'No los compartimos con nadie, salvo con el SAT y el proveedor de facturación cuando pides factura. ' +
  'Puedes pedir en el mostrador ver, corregir o borrar tus datos. El aviso integral está a tu disposición en el negocio.';

const FIELD_WORDS: Record<string, string> = {
  name: 'El nombre',
  phone: 'El teléfono',
  email: 'El correo',
  notes: 'Las notas',
  privacyAccepted: 'El aviso de privacidad',
  'fiscal.rfc': 'El RFC',
  'fiscal.legalName': 'La razón social',
  'fiscal.taxRegime': 'El régimen fiscal',
  'fiscal.postalCode': 'El código postal fiscal',
  'fiscal.cfdiUse': 'El uso del CFDI',
};

const PROBLEM_WORDS: Record<string, string> = {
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

function text(data: FormData, name: string): string {
  const value = data.get(name);
  return typeof value === 'string' ? value.trim() : '';
}

function optional(data: FormData, name: string): string | null {
  const value = text(data, name);
  return value === '' ? null : value;
}

/**
 * Reads the customer form. The rules live in the core, which answers field by field; here only the shape is read.
 *
 * @param data - The submitted form.
 * @returns The request for the core.
 */
export function customerRequestFromForm(data: FormData): CustomerRequest {
  const withFiscal = data.get('withFiscal') === 'on';
  return {
    name: text(data, 'name'),
    phone: optional(data, 'phone'),
    email: optional(data, 'email'),
    notes: optional(data, 'notes'),
    fiscal: withFiscal
      ? {
          rfc: text(data, 'rfc').toUpperCase(),
          legalName: text(data, 'legalName'),
          taxRegime: text(data, 'taxRegime'),
          postalCode: text(data, 'postalCode'),
          cfdiUse: text(data, 'cfdiUse').toUpperCase(),
        }
      : null,
  };
}

/**
 * Turns an answer of the core that was not a success into what the form shows.
 *
 * @param result - The failed answer.
 * @returns The messages by field and for the whole form.
 */
export function customerFailure(result: Extract<CoreResult<unknown>, { ok: false }>): CustomerFormState {
  if (result.status === 400 && Array.isArray(result.problem.errors)) {
    const errors: Record<string, string> = {};
    for (const error of result.problem.errors as { field?: unknown; code?: unknown }[]) {
      const field = typeof error.field === 'string' ? error.field : 'form';
      const code = typeof error.code === 'string' ? error.code : '';
      errors[field] = `${FIELD_WORDS[field] ?? 'Un dato'}: ${PROBLEM_WORDS[code] ?? 'no es válido'}.`;
    }
    return { errors, message: 'Revisa los datos marcados.' };
  }
  if (result.status === 409) {
    return { errors: {}, message: 'Alguien cambió este cliente mientras lo editabas. Recarga la página.' };
  }
  if (result.status === 410) {
    return { errors: {}, message: 'Este cliente fue borrado y ya no se puede cambiar.' };
  }
  if (result.status === 403) {
    return { errors: {}, message: 'Tu rol no permite hacer esto.' };
  }
  if (result.status === 404) {
    return { errors: {}, message: 'Ese cliente no existe.' };
  }
  return { errors: {}, message: 'El servidor no respondió. Intenta de nuevo en un momento.' };
}

/** The words of an entry of the history. */
export const HISTORY_KIND_WORDS: Record<'SALE' | 'RETURN' | 'INVOICE', string> = {
  SALE: 'Compra',
  RETURN: 'Devolución',
  INVOICE: 'Factura',
};
