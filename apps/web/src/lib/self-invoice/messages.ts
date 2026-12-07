import type { PortalProblem, PortalTicket } from './portal-api';
import type { ReceiverField } from './fiscal';

const PROBLEM_MESSAGES: Readonly<Record<string, string>> = {
  ticket_not_found:
    'No encontramos un ticket con ese código y ese total. Revisa los dos; si compraste hace unos minutos, espera un poco y vuelve a intentar.',
  too_many_attempts: 'Hubo demasiados intentos. Espera un rato y vuelve a intentar.',
  challenge_failed: 'La verificación de seguridad expiró. Vuelve a intentar.',
  already_invoiced:
    'Este ticket ya tiene factura. Si es tuya, escribe el mismo RFC con el que la pediste para descargarla otra vez.',
  out_of_window: 'El plazo para facturar este ticket terminó: el SAT pide facturar dentro del mes de la compra. Acude a la tienda.',
  in_global: 'Este ticket ya se incluyó en la factura global de la tienda. Acude a la tienda para que te lo facturen.',
  has_returns: 'Este ticket tiene una devolución. Acude a la tienda para facturar lo que te quedaste.',
  in_progress: 'Este ticket se está facturando en este momento. Espera un minuto y vuelve a intentar.',
  invalid_fiscal_data: 'Revisa los datos marcados.',
  provider_rejected: 'El SAT rechazó los datos fiscales. Compáralos con tu constancia de situación fiscal.',
  provider_not_configured: 'Este negocio todavía no factura en línea. Acude a la tienda.',
  outcome_unknown: 'El servicio de facturación no respondió. Envía los mismos datos otra vez en un minuto: no se facturará dos veces.',
  provider_unavailable: 'El servicio de facturación no respondió. Intenta en un minuto.',
  invalid_code: 'El código son 12 letras y números, como aparece en tu ticket.',
  invalid_total: 'Escribe el total del ticket, por ejemplo 1,234.50.',
  rate_limited: 'Hiciste demasiadas solicitudes. Espera unos minutos y vuelve a intentar.',
  unavailable: 'No pudimos comunicarnos con el sistema. Intenta en un momento.',
};

/**
 * The sentence the buyer reads for a refusal of the portal.
 *
 * @param problem the refusal
 * @returns a message in Spanish
 */
export function problemMessage(problem: Pick<PortalProblem, 'code'>): string {
  return PROBLEM_MESSAGES[problem.code] ?? PROBLEM_MESSAGES.unavailable!;
}

const FIELD_CODE_MESSAGES: Readonly<Record<string, string>> = {
  required: 'Este dato es obligatorio.',
  invalid_format: 'El formato no es válido.',
  generic_rfc_not_allowed: 'El RFC genérico no sirve para una factura a tu nombre.',
  unknown_regime: 'Ese régimen no existe en el catálogo del SAT.',
  regime_does_not_fit_taxpayer_type: 'Ese régimen no corresponde a tu tipo de RFC.',
  unknown_cfdi_use: 'Ese uso del CFDI no existe en el catálogo del SAT.',
  too_long: 'Es demasiado largo.',
};

/**
 * Turns the field errors the core returned into messages next to each field of the form.
 *
 * @param fieldErrors the errors, with fields such as `receiver.taxId`
 * @returns a message per field of the form
 */
export function fieldMessages(fieldErrors: PortalProblem['fieldErrors']): Partial<Record<ReceiverField, string>> {
  const messages: Partial<Record<ReceiverField, string>> = {};
  for (const error of fieldErrors) {
    const field = error.field.replace(/^receiver\./u, '') as ReceiverField;
    messages[field] = FIELD_CODE_MESSAGES[error.code] ?? 'Revisa este dato.';
  }
  return messages;
}

/**
 * What the portal says about a ticket it found.
 *
 * @param ticket the ticket
 * @returns null when it can be invoiced, otherwise why not
 */
export function ticketStateMessage(ticket: PortalTicket): string | null {
  switch (ticket.state) {
    case 'AVAILABLE':
      return null;
    case 'ALREADY_INVOICED':
      return problemMessage({ code: 'already_invoiced' });
    case 'OUT_OF_WINDOW':
      return problemMessage({ code: 'out_of_window' });
    case 'IN_GLOBAL':
      return problemMessage({ code: 'in_global' });
    case 'HAS_RETURNS':
      return problemMessage({ code: 'has_returns' });
  }
}
