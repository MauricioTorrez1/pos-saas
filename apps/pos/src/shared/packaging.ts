import { formatCents, lineAmountCents, packageUnitPriceE4, quantityOf, type Unit } from '@pos-saas/money';

/**
 * A way to sell a product besides its base unit (E1-71, ADR 0105): a package of 100 screws, a box of 500, a roll of 100 m.
 * The line of a package is still in the base unit, so the stock moves 100 pieces when one package of 100 is sold.
 */
export interface ProductPackaging {
  /** UUIDv7 of the packaging. */
  readonly id: string;
  readonly productId: string;
  /** What the shop calls it: «Paquete de 100», «Caja», «Bolsa». */
  readonly name: string;
  /** What one package holds, in thousandths of the base unit of the product: 100 pieces is 100000. */
  readonly unitsMilli: number;
  /** Its own barcode, so scanning the box adds the box. Null when it has none. */
  readonly barcode: string | null;
  /** The price of one whole package with VAT, in cents, when the owner set one. Null: its units at the price of the product. */
  readonly packagePriceCents: number | null;
}

/** The longest name of a packaging, so it fits on a line of the ticket next to the product. */
export const MAX_PACKAGING_NAME_LENGTH = 40;

/** More presentations than any product has, so a broken screen cannot flood the table. */
export const MAX_PACKAGINGS_PER_PRODUCT = 10;

/** What the owner wants a packaging to be. Without `packagingId` it is a new one. */
export interface SavePackagingRequest {
  readonly productId: string;
  readonly packagingId?: string;
  readonly name: string;
  readonly unitsMilli: number;
  readonly barcode: string | null;
  readonly packagePriceCents: number | null;
  /** The PIN of an owner, when a cashier asks. */
  readonly ownerPin?: string;
}

/** Why a packaging could not be saved or removed because nobody approved it. */
export type PackagingRefusal =
  | { readonly status: 'authorization_required' }
  | { readonly status: 'wrong_pin'; readonly attemptsLeft: number }
  | { readonly status: 'locked'; readonly until: string };

/** How saving a packaging ended. */
export type SavePackagingResult =
  | { readonly status: 'saved'; readonly packagings: readonly ProductPackaging[] }
  | { readonly status: 'not_found' }
  /** Another product or packaging already has the barcode. Nothing was written. */
  | { readonly status: 'duplicate_code'; readonly code: string; readonly ownerName: string }
  /** What was typed cannot be a packaging. Nothing was written. */
  | { readonly status: 'invalid'; readonly message: string }
  | PackagingRefusal;

/** How removing a packaging ended. The sales that sold it keep its name and size. */
export type RemovePackagingResult =
  | { readonly status: 'removed'; readonly packagings: readonly ProductPackaging[] }
  | { readonly status: 'not_found' }
  | PackagingRefusal;

/** The packaging chosen for a line of the sale, as the line keeps it. */
export interface SalePackaging {
  readonly id: string;
  readonly name: string;
  readonly unitsMilli: number;
  /** True when the package has its own price, so a club list or a one-time price does not apply to it. */
  readonly hasOwnPrice: boolean;
}

/**
 * The price per base unit that a line of a packaging is charged at: its own package price spread over its units, or the
 * price of the product.
 *
 * @param packaging the packaging
 * @param unit the base unit of the product
 * @param productPriceE4 the price per unit the product is sold at
 * @returns the price per base unit in ten-thousandths of a peso
 */
export function packagingUnitPriceE4(packaging: Pick<ProductPackaging, 'unitsMilli' | 'packagePriceCents'>, unit: Unit, productPriceE4: number): number {
  return packaging.packagePriceCents === null ? productPriceE4 : packageUnitPriceE4(packaging.packagePriceCents, quantityOf(packaging.unitsMilli, unit));
}

/**
 * What one package is charged in a sale, which may be a cent away from the typed package price when its units do not
 * divide it (ADR 0105).
 *
 * @param packaging the packaging
 * @param unit the base unit of the product
 * @param productPriceE4 the price per unit the product is sold at
 * @returns the amount of one package in cents
 */
export function packagingAmountCents(packaging: Pick<ProductPackaging, 'unitsMilli' | 'packagePriceCents'>, unit: Unit, productPriceE4: number): number {
  return lineAmountCents(packagingUnitPriceE4(packaging, unit, productPriceE4), quantityOf(packaging.unitsMilli, unit));
}

/**
 * Says what is wrong with a packaging before it is saved.
 *
 * @param request the name, the units and the price typed
 * @param unit the base unit of the product
 * @returns the problem in Spanish, or null when it can be saved
 */
export function problemWithPackaging(request: Pick<SavePackagingRequest, 'name' | 'unitsMilli' | 'packagePriceCents' | 'barcode'>, unit: Unit): string | null {
  const name = request.name.trim();
  if (name === '' || [...name].length > MAX_PACKAGING_NAME_LENGTH) {
    return `Escribe el nombre de la presentación, de hasta ${MAX_PACKAGING_NAME_LENGTH} letras, por ejemplo «Paquete de 100».`;
  }
  if (!Number.isSafeInteger(request.unitsMilli) || request.unitsMilli <= 0) {
    return 'Escribe cuántas unidades trae, mayor que cero.';
  }
  if (unit === 'piece' && request.unitsMilli % 1000 !== 0) {
    return 'Las piezas van enteras: escribe cuántas piezas trae, por ejemplo 100.';
  }
  if (unit === 'piece' && request.unitsMilli === 1000) {
    return 'Una presentación de 1 pieza es la pieza misma. Escribe 2 o más.';
  }
  if (request.packagePriceCents !== null && (!Number.isSafeInteger(request.packagePriceCents) || request.packagePriceCents <= 0)) {
    return 'El precio del paquete debe ser mayor que cero, o déjalo vacío para cobrar sus unidades al precio del producto.';
  }
  if (request.barcode !== null && request.barcode.trim() === '') {
    return 'El código de la presentación no puede ir en blanco.';
  }
  return null;
}

/**
 * Names how many packages a line has, as the sale and the ticket show it.
 *
 * @param packaging the name and the size of the package
 * @param quantityMilli the quantity of the line in thousandths of the base unit
 * @returns text such as «1 paquete de 100» or «3 × Caja»
 */
export function packagingCountLabel(packaging: { readonly name: string; readonly unitsMilli: number }, quantityMilli: number): string {
  const count = Math.floor(quantityMilli / packaging.unitsMilli);
  const name = packaging.name.trim();
  return count === 1 ? `1 ${lowerFirst(name)}` : `${count} × ${name}`;
}

/**
 * Describes one packaging for the list of choices: its name, its size and what one costs.
 *
 * @param packaging the packaging
 * @param unitLabelText the short name of the base unit, such as «pza»
 * @param amountCents what one package is charged
 * @returns text such as «Paquete de 100 (100 pza) · $45.00»
 */
export function describePackaging(packaging: Pick<ProductPackaging, 'name' | 'unitsMilli'>, unitLabelText: string, amountCents: number): string {
  return `${packaging.name} (${formatUnits(packaging.unitsMilli)} ${unitLabelText}) · ${formatCents(amountCents)}`;
}

/**
 * Shows a quantity of the base unit without needless decimals: 100 for 100000, 2.5 for 2500.
 *
 * @param milli thousandths of the unit
 * @returns the number as text
 */
export function formatUnits(milli: number): string {
  const whole = Math.floor(milli / 1000);
  const thousandths = milli % 1000;
  return thousandths === 0 ? String(whole) : `${whole}.${String(thousandths).padStart(3, '0').replace(/0+$/u, '')}`;
}

function lowerFirst(text: string): string {
  return text.charAt(0).toLowerCase() + text.slice(1);
}
