/** The three ways of paying the cashier picks with one letter (E1-84, ADR 0127). */
export type QuickMethod = 'cash' | 'card' | 'transfer';

/** The letter of each method: «E» de efectivo, «T» de tarjeta, «S» de SPEI (transferencia). */
export const QUICK_METHOD_KEYS: Readonly<Record<QuickMethod, string>> = { cash: 'E', card: 'T', transfer: 'S' };

/** What a key does on the payment screen when the focus is not in a box. */
export type PaymentKeyAction = { readonly kind: 'select'; readonly method: QuickMethod } | { readonly kind: 'cash_digit'; readonly text: string } | null;

/** The fields of a key event this module reads, so it can be tested without a browser. */
export interface PaymentKey {
  readonly key: string;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly metaKey: boolean;
}

const DIGIT_OR_POINT = /^[0-9.]$/u;

/**
 * Says what a key pressed outside every box means on the payment screen. The letters choose the method, in upper or lower
 * case, and a digit or a point starts typing the cash received, so «150» and F2 still charge with change.
 *
 * @param event the key that was pressed
 * @returns the action, or null when the key means nothing here (or carries Ctrl, Alt or the Windows key)
 */
export function paymentKeyAction(event: PaymentKey): PaymentKeyAction {
  if (event.ctrlKey || event.altKey || event.metaKey) {
    return null;
  }
  const letter = event.key.toUpperCase();
  const method = (Object.keys(QUICK_METHOD_KEYS) as QuickMethod[]).find((candidate) => QUICK_METHOD_KEYS[candidate] === letter);
  if (method !== undefined) {
    return { kind: 'select', method };
  }
  return DIGIT_OR_POINT.test(event.key) ? { kind: 'cash_digit', text: event.key } : null;
}

/**
 * Tells whether the keyboard is writing into a box. There the letters and digits belong to the box: an «E» is part of a
 * transfer reference, never a change of method.
 *
 * @param element the element that has the focus
 * @returns true for a text or number box, a text area, a list, or editable text
 */
export function isTypingTarget(element: Element | null): boolean {
  if (element === null) {
    return false;
  }
  if (element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement) {
    return true;
  }
  if (element instanceof HTMLInputElement) {
    return !['button', 'checkbox', 'radio', 'submit', 'reset', 'image', 'file', 'range', 'color'].includes(element.type);
  }
  // jsdom leaves isContentEditable undefined, so it is compared with true.
  return element instanceof HTMLElement && element.isContentEditable === true;
}
