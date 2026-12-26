import { saleTotals } from '@pos-saas/money';

import type { SalePayment, SaleToSave } from '../sale-recorder';
import { selfInvoiceCode } from '../../../shared/self-invoice-code';
import { isFractionalPackaging, packagingCountLabel, priceEachE4 } from '../../../shared/packaging';
import { formatFolio, type TicketClub, type TicketData } from './ticket';

/** What turns a saved sale into a ticket. */
export interface TicketSource {
  readonly folio: number;
  readonly completedAt: string;
  readonly payments: readonly SalePayment[];
  /** Cash given back, or null when it is not known, as in a reprint. */
  readonly changeCents: number | null;
  readonly isReprint: boolean;
  /** The past day of a backdated capture, which the ticket prints (E1-60). */
  readonly businessDay?: string | null;
  /** The club section, for a sale of a member (F2-06). */
  readonly club?: TicketClub | null;
}

/**
 * Gathers what a ticket shows from a saved sale. The VAT is worked out again from the lines, so the ticket always
 * agrees with them (ADR 0023).
 *
 * @param businessName the name printed at the top
 * @param sale the sale, as it was saved
 * @param source its folio, its time, how it was paid, and whether this is a reprint
 * @returns the data for `renderTicket`
 */
export function toTicketData(businessName: string, sale: SaleToSave, source: TicketSource): TicketData {
  const { subtotalCents, taxGroups, totalCents } = saleTotals(
    sale.lines.map((line) => ({ totalCents: line.totals.totalCents, taxRate: line.totals.taxRate })),
  );
  return {
    businessName,
    folio: formatFolio(source.folio),
    completedAt: source.completedAt,
    lines: sale.lines.map((line) => {
      const promotions = (line.promotion?.promotions ?? []).map((promotion) => ({ name: promotion.ruleName, discountCents: promotion.discountCents }));
      const modifiers = (line.modifiers ?? []).map((modifier) => ({ name: modifier.optionName, priceCents: modifier.priceCents }));
      const base = {
        quantity: line.quantity,
        unitPriceE4: line.unitPriceE4,
        totalCents: line.totals.totalCents,
        ...(promotions.length === 0 ? {} : { promotions }),
        ...(modifiers.length === 0 ? {} : { modifiers }),
      };
      const { packaging } = line;
      if (packaging === undefined) {
        return { ...base, name: line.productName };
      }
      if (isFractionalPackaging(packaging, line.quantity.unit)) {
        // Pieces of a product stocked by the kilo print as counted, at the price of one piece (E1-75, ADR 0109).
        const count = line.quantity.milli / packaging.unitsMilli;
        return { ...base, name: line.productName, countedAs: { text: `${count} × ${packaging.name.trim()}`, priceEachE4: priceEachE4(line.unitPriceE4, packaging.unitsMilli) } };
      }
      return { ...base, name: `${line.productName} (${packagingCountLabel(packaging, line.quantity.milli)})` };
    }),
    subtotalCents,
    taxGroups,
    totalCents,
    payments: source.payments,
    changeCents: source.changeCents,
    isReprint: source.isReprint,
    backdatedDay: source.businessDay ?? null,
    selfInvoiceCode: selfInvoiceCode(sale.saleId),
    club: source.club ?? null,
  };
}
