import { formatCents, lineAmountCents, packageUnitPriceE4, quantityOf, type Unit } from '@pos-saas/money';

/**
 * A way to sell a product besides its base unit (E1-71, ADR 0106): a package of 100 screws, a box of 500, a roll of 100 m.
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
 * divide it (ADR 0106).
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

/** One whole base unit in thousandths: a presentation below it is a part of the unit, such as one nail of 0.012 kg. */
const MILLI_PER_UNIT = 1000;

/**
 * Says whether a presentation is a part of a measured base unit (E1-75, ADR 0109): one nail of 0.012 kg of a product
 * stocked by the kilo, or a quarter kilo. The cashier counts how many, and the line still moves kilos.
 *
 * @param packaging the size of the presentation
 * @param unit the base unit of the product
 * @returns true when it holds less than one measured unit
 */
export function isFractionalPackaging(packaging: { readonly unitsMilli: number }, unit: Unit): boolean {
  return unit !== 'piece' && packaging.unitsMilli < MILLI_PER_UNIT;
}

/**
 * The price of one presentation at the price per base unit of its line, rounded half up to the ten-thousandth, so the
 * ticket can say «25 × Pieza a $1.00» while the line is charged by the kilo (E1-75, ADR 0109).
 *
 * @param unitPriceE4 the price per base unit the line is charged at
 * @param unitsMilli what one presentation holds, in thousandths of the base unit
 * @returns the price of one presentation in ten-thousandths of a peso
 */
export function priceEachE4(unitPriceE4: number, unitsMilli: number): number {
  return Math.floor((unitPriceE4 * unitsMilli * 2 + MILLI_PER_UNIT) / (2 * MILLI_PER_UNIT));
}

/** What weighing several pieces says about one of them. */
export type PieceWeighing =
  | {
      readonly status: 'ok';
      /** What one piece holds, rounded half up to the thousandth of the base unit (the gram for kilos). */
      readonly unitsMilli: number;
      /** True when that rounding moves the weight of a piece more than 5 %, so the stock of pieces drifts. */
      readonly isRoughlyRounded: boolean;
    }
  | { readonly status: 'too_light' };

/** How far the rounded weight of a piece may be from the real one before the panel warns, in basis points. */
const ROUGH_ROUNDING_BP = 500;

/**
 * Works out what one piece weighs from several weighed together (E1-75, ADR 0109): 100 nails that weigh 1.2 kg make one
 * of 0.012 kg. Weighing many pieces at once keeps the rounding to the gram small.
 *
 * @param totalMilli what the pieces weigh together, in thousandths of the base unit
 * @param pieces how many pieces were weighed, a whole number above zero
 * @returns the weight of one piece, or `too_light` when one weighs less than half a thousandth of the unit
 * @throws RangeError if the count or the weight is not a positive whole number
 */
export function weighPieces(totalMilli: number, pieces: number): PieceWeighing {
  if (!Number.isSafeInteger(totalMilli) || totalMilli <= 0 || !Number.isSafeInteger(pieces) || pieces <= 0) {
    throw new RangeError('The weight and the count of the pieces must be whole numbers above zero');
  }
  const unitsMilli = Math.floor((2 * totalMilli + pieces) / (2 * pieces));
  if (unitsMilli === 0) {
    return { status: 'too_light' };
  }
  const driftBp = Math.abs(unitsMilli * pieces - totalMilli) * 10_000;
  return { status: 'ok', unitsMilli, isRoughlyRounded: driftBp > ROUGH_ROUNDING_BP * totalMilli };
}

function lowerFirst(text: string): string {
  return text.charAt(0).toLowerCase() + text.slice(1);
}
