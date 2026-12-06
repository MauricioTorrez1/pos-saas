import type { TaxRate } from '@pos-saas/money';

import { MAX_PRODUCT_NAME_LENGTH, unitCostText } from '../../shared/product-admin';
import type { CatalogItem } from '../../shared/supplier-catalog';
import { costWithTaxText, type ProductFormValues } from './product-form';

/**
 * Writes the cost of one base unit of an item with the VAT of the product, to the cent, as the owner reads costs (E1-66).
 * The lists keep their costs before VAT (ADR 0068), so only the VAT of the product is added, with integers.
 *
 * @param item the item of the list
 * @param taxRate the VAT the new product has in the form
 * @returns text such as "$9.92"
 */
export function catalogCostWithVatText(item: CatalogItem, taxRate: TaxRate): string {
  return `$${costWithTaxText(unitCostText(item.baseUnitCostE6), taxRate)}`;
}

/**
 * Writes the day of a list as people in Mexico read it.
 *
 * @param listDate the day as YYYY-MM-DD
 * @returns text such as "17/11/2026"
 */
export function listDateText(listDate: string): string {
  const [year, month, day] = listDate.split('-');
  return `${day ?? ''}/${month ?? ''}/${year ?? ''}`;
}

/**
 * What linking a new product to an item changes in its form: the cost becomes the item's cost of one base unit before VAT,
 * which the form shows with VAT, and an empty name takes the description of the list. What the owner already typed in the
 * name is never replaced.
 *
 * @param values what the boxes hold now
 * @param item the item the owner chose
 * @returns the boxes to change
 */
export function formPatchForCatalogItem(values: ProductFormValues, item: CatalogItem): Partial<ProductFormValues> {
  const cost = unitCostText(item.baseUnitCostE6);
  if (values.name.trim() !== '') {
    return { cost };
  }
  return { cost, name: [...item.description.trim()].slice(0, MAX_PRODUCT_NAME_LENGTH).join('') };
}
