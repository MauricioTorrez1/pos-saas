import type { CoreResult } from '../catalog/core-api';

/** The part of the form a problem belongs to, so the message shows next to it. */
export type RuleField = 'name' | 'priority' | 'validity' | 'target' | 'minQuantity' | 'action' | 'form';

/** Problems of a form, by field. */
export type RuleErrors = Partial<Record<RuleField, string>>;

/** The field and the Spanish sentence of each shared code of ADR 0141, plus the codes of the endpoint. */
const CODE_MESSAGES: Record<string, { field: RuleField; message: string }> = {
  invalid_rule: { field: 'form', message: 'La promoción está incompleta. Revisa todos los campos.' },
  unsupported_version: { field: 'form', message: 'Esta promoción usa un tipo que el sistema central no conoce todavía.' },
  invalid_name: { field: 'name', message: 'Escribe un nombre de 1 a 120 letras, sin espacios al principio ni al final.' },
  invalid_priority: { field: 'priority', message: 'La prioridad es un número entero del 0 al 1000.' },
  stacking_not_supported: { field: 'form', message: 'Por ahora cada producto recibe una sola promoción a la vez.' },
  invalid_validity: { field: 'validity', message: 'Revisa las fechas: el último día no puede ser antes del primero.' },
  invalid_target: { field: 'target', message: 'Elige a qué productos, categorías o marcas aplica (sin repetir).' },
  invalid_condition: { field: 'minQuantity', message: 'La cantidad mínima es un número de 0 en adelante, con hasta 3 decimales.' },
  unknown_action: { field: 'action', message: 'Elige qué hace la promoción.' },
  invalid_action_value: { field: 'action', message: 'Revisa el descuento: el valor está fuera de lo permitido.' },
  invalid_id: { field: 'form', message: 'Recarga la página y vuelve a intentarlo.' },
  missing_revision: { field: 'form', message: 'Recarga la página y vuelve a intentarlo.' },
};

/**
 * Turns a shared error code into the field and the sentence the owner reads.
 *
 * @param code - A code of `PromotionError` or of the 422 answer of the core.
 * @returns Where to show the problem and what to say.
 */
export function messageForCode(code: string): { field: RuleField; message: string } {
  return CODE_MESSAGES[code] ?? { field: 'form', message: 'El sistema central no aceptó la promoción.' };
}

/**
 * Turns a failed call to `/promotions/rules` into errors of the form.
 *
 * @param result - The failed call.
 * @param saving - `create` or `update`, because a 409 means different things in each.
 */
export function failureErrors(result: Extract<CoreResult<unknown>, { ok: false }>, saving: 'create' | 'update' | 'remove'): RuleErrors {
  const code = typeof result.problem.code === 'string' ? result.problem.code : null;
  if (result.status === 422 && code) {
    const { field, message } = messageForCode(code);
    return { [field]: message };
  }
  if (result.status === 409) {
    return {
      form:
        saving === 'create'
          ? 'Ya hay otra promoción con este identificador. Recarga la página y captúrala de nuevo.'
          : 'Alguien cambió esta promoción mientras la veías. Recarga la página para ver cómo quedó.',
    };
  }
  if (result.status === 404) {
    return { form: 'Esta promoción ya no existe; quizá alguien la archivó.' };
  }
  if (result.status === 403) {
    return { form: 'Solo el dueño puede manejar promociones.' };
  }
  if (result.status === 0 || result.status >= 500) {
    return { form: 'El sistema central no responde. Intenta de nuevo en un momento; no se guardó nada.' };
  }
  return { form: 'El sistema central no aceptó la promoción.' };
}
