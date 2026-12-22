import type { ReactElement } from 'react';

/**
 * Shows the local folio of each card of a sale that was just charged (E1-83, ADR 0126), so the cashier can check it
 * against the voucher of the terminal.
 *
 * @param props.folios the folios, such as `TLAPC10000001`; nothing is shown without one
 * @returns the lines, or null
 */
export function CardFolios({ folios }: { readonly folios: readonly string[] }): ReactElement | null {
  if (folios.length === 0) {
    return null;
  }
  return (
    <p className="payment-card-folio" aria-label="Folio local de la tarjeta">
      {folios.map((folio) => `Folio de tarjeta ${folio}`).join(' · ')}
    </p>
  );
}
