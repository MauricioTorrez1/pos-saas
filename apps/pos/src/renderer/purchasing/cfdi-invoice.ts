/**
 * Reads the XML of a Mexican electronic invoice (CFDI 3.3 or 4.0) for the fast receiving panel (E1-77, ADR 0111): its folio,
 * its totals and what each concept says. Every amount is read as decimal text into whole numbers: no float touches money.
 */

/** One concept of the invoice: a product, how many and at what cost before VAT, net of its discount. */
export interface InvoiceConcept {
  /** `NoIdentificacion`: the code the supplier gives the product, or null when the invoice has none. */
  readonly code: string | null;
  readonly description: string;
  /** `Cantidad` rounded to thousandths. */
  readonly quantityMilli: number;
  /** The cost per unit before VAT, net of the discount of the concept, in millionths of a peso. */
  readonly unitCostE6: number;
}

/** What the panel takes from an invoice. */
export interface InvoiceReading {
  /** `Serie` and `Folio` together, such as "A-1234", or an empty text. */
  readonly folio: string;
  /** What the invoice charges before VAT, net of discounts, in cents. */
  readonly subtotalCents: number;
  /** What the invoice charges with taxes, in cents. */
  readonly totalCents: number;
  readonly concepts: readonly InvoiceConcept[];
}

/**
 * Reads a decimal number written as text into a whole number at a scale, rounding half up past it.
 *
 * @param text the number, such as "12.345678"
 * @param decimals how many decimals the whole number keeps: 2 for cents, 6 for millionths
 * @returns the scaled number, or null when the text is not a number of zero or more
 */
export function scaledDecimal(text: string | null, decimals: number): bigint | null {
  const match = /^([0-9]+)(?:\.([0-9]+))?$/.exec((text ?? '').trim());
  if (match === null) {
    return null;
  }
  const fraction = match[2] ?? '';
  const kept = fraction.slice(0, decimals).padEnd(decimals, '0');
  const roundsUp = (fraction[decimals] ?? '0') >= '5';
  return BigInt(`${match[1]}${kept}`) + (roundsUp ? 1n : 0n);
}

function attribute(element: Element, name: string): string | null {
  const value = element.getAttribute(name);
  return value === null || value.trim() === '' ? null : value.trim();
}

/**
 * Reads the concepts and the totals of a CFDI.
 *
 * @param xml the text of the XML file
 * @returns what the panel needs, or null when the text is not a CFDI or one of its amounts cannot be read
 */
export function readCfdi(xml: string): InvoiceReading | null {
  const document = new DOMParser().parseFromString(xml, 'application/xml');
  const voucher = document.documentElement;
  if (voucher === null || voucher.localName !== 'Comprobante' || document.getElementsByTagName('parsererror').length > 0) {
    return null;
  }
  const subtotal = scaledDecimal(attribute(voucher, 'SubTotal'), 2);
  const discount = scaledDecimal(attribute(voucher, 'Descuento') ?? '0', 2);
  const total = scaledDecimal(attribute(voucher, 'Total'), 2);
  if (subtotal === null || discount === null || total === null) {
    return null;
  }
  const concepts: InvoiceConcept[] = [];
  for (const concept of Array.from(document.getElementsByTagNameNS('*', 'Concepto'))) {
    const reading = readConcept(concept);
    if (reading === null) {
      return null;
    }
    concepts.push(reading);
  }
  const folio = [attribute(voucher, 'Serie'), attribute(voucher, 'Folio')].filter((part) => part !== null).join('-');
  return { folio, subtotalCents: Number(subtotal - discount), totalCents: Number(total), concepts };
}

function readConcept(concept: Element): InvoiceConcept | null {
  const quantityMilli = scaledDecimal(attribute(concept, 'Cantidad'), 3);
  const amountE6 = scaledDecimal(attribute(concept, 'Importe'), 6);
  const discountE6 = scaledDecimal(attribute(concept, 'Descuento') ?? '0', 6);
  const unitValueE6 = scaledDecimal(attribute(concept, 'ValorUnitario'), 6);
  if (quantityMilli === null || quantityMilli === 0n || amountE6 === null || discountE6 === null || unitValueE6 === null) {
    return null;
  }
  // Without a discount the unit value is exact; with one, the net amount is spread over the quantity, rounded half up.
  const unitCostE6 = discountE6 === 0n ? unitValueE6 : ((amountE6 - discountE6) * 1_000n * 2n + quantityMilli) / (quantityMilli * 2n);
  return {
    code: attribute(concept, 'NoIdentificacion'),
    description: attribute(concept, 'Descripcion') ?? '',
    quantityMilli: Number(quantityMilli),
    unitCostE6: Number(unitCostE6),
  };
}
