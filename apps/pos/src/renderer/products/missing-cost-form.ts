import type { TaxRate } from '@pos-saas/money';

import { costWithoutTaxE6 } from '../../shared/pricing';
import { readUnitCost, unitCostText, type CostReading } from '../../shared/product-admin';
import { costWithoutTaxText, costWithTaxText } from './product-form';

/** The two boxes of the cost while the person types, and which one they typed last: that one is the truth. */
export interface CostBoxes {
  /** «Costo c/IVA», as typed or worked out. */
  readonly withVat: string;
  /** «Costo s/IVA», as typed or worked out. */
  readonly withoutVat: string;
  readonly typed: 'withVat' | 'withoutVat';
}

export const EMPTY_COST_BOXES: CostBoxes = { withVat: '', withoutVat: '', typed: 'withVat' };

/**
 * Takes what was typed in «Costo c/IVA» and works out «Costo s/IVA» with the VAT of the product.
 *
 * @param text what was typed
 * @param taxRate the VAT of the product
 * @returns both boxes, the one without VAT empty while the text is not a cost
 */
export function typeCostWithVat(text: string, taxRate: TaxRate): CostBoxes {
  return { withVat: text, withoutVat: costWithoutTaxText(text, taxRate) ?? '', typed: 'withVat' };
}

/**
 * Takes what was typed in «Costo s/IVA» and works out «Costo c/IVA» with the VAT of the product.
 *
 * @param text what was typed
 * @param taxRate the VAT of the product
 * @returns both boxes, the one with VAT empty while the text is not a cost
 */
export function typeCostWithoutVat(text: string, taxRate: TaxRate): CostBoxes {
  return { withVat: costWithTaxText(text, taxRate), withoutVat: text, typed: 'withoutVat' };
}

/**
 * Fills both boxes with a cost before VAT, as a supplier price list gives it.
 *
 * @param costE6 the cost before VAT, in millionths of a peso
 * @param taxRate the VAT of the product
 * @returns both boxes, the one without VAT as the truth
 */
export function costBoxesOf(costE6: number, taxRate: TaxRate): CostBoxes {
  return typeCostWithoutVat(unitCostText(costE6), taxRate);
}

/**
 * Reads the cost to save: the product keeps it before VAT, in millionths of a peso, as the panel of a product does (F10).
 * The box typed last is the one read, so no rounding of the other box changes what the person wrote.
 *
 * @param boxes the two boxes
 * @param taxRate the VAT of the product
 * @returns the cost before VAT, or what to tell the person
 */
export function readCostBoxes(boxes: CostBoxes, taxRate: TaxRate): CostReading {
  const typed = boxes.typed === 'withVat' ? boxes.withVat : boxes.withoutVat;
  if (typed.trim() === '') {
    return { ok: false, message: 'Escribe el costo con IVA o sin IVA, o salta este producto.' };
  }
  const reading = readUnitCost(typed);
  if (!reading.ok || boxes.typed === 'withoutVat') {
    return reading;
  }
  return { ok: true, unitCostE6: costWithoutTaxE6(reading.unitCostE6, taxRate) };
}
