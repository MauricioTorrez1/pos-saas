import { lineTotals, quantityOf, saleTotals, taxRateOf } from '@pos-saas/money';

import { lineIngredientsOf, modifiersE4, selectModifiers } from '../../shared/composition';
import { MISC_PRODUCT_ID, MISC_TAX_RATE_BP } from '../../shared/miscellaneous';
import { packagingUnitPriceE4 } from '../../shared/packaging';
import { cleanPrescription, prescriptionProblem } from '../../shared/prescription';
import type { CatalogProduct, PendingSale, PendingSaleRequest, SavePendingSaleResult } from '../../shared/pos-api';
import { applySalePromotions, type PromotionRuleRecord } from '../../shared/promotions';
import type { AuditLog } from '../audit/audit-log';
import type { AuthService } from '../auth/auth-service';
import type { ProductCatalog } from '../local-store/product-catalog';
import { localDayOf } from '../reports/period';
import type { SaleStore } from '../local-store/sale-store';
import type { PriceHistoryReader } from '../pricing/price-change-service';
import type { SaleCouponUse } from '../promotions/coupon-desk';
import type { TraceabilityBook } from '../traceability/traceability-book';
import { uuidV7 } from '../uuid-v7';
import type { SaleDiningToSave, SaleLineToSave, SaleToSave } from './sale-recorder';

/** Who sells, and in which cash session, so the cut can count the sale. */
export interface SaleContext {
  readonly cashierId: string;
  readonly cashSessionId: string;
}

/**
 * What the screen can do with a sale that has not been paid: save it before charging, and confirm or cancel it when the
 * register comes back from a power cut (ADR 0010, RF-017).
 */
export class PendingSales {
  readonly #catalog: Pick<ProductCatalog, 'findById'>;
  readonly #sales: SaleStore;
  readonly #context: () => SaleContext | null;
  readonly #misc: MiscSupport | null;
  readonly #priceHistory: PriceHistoryReader | null;
  readonly #listPricer: ListPricer | null;
  readonly #promotions: SalePromotionSource | null;
  readonly #trace: Pick<TraceabilityBook, 'problemWith'> | null;
  readonly #coupons: SaleCouponSource | null;
  readonly #tables: TableCheckSource | null;

  /**
   * @param catalog where the prices come from
   * @param sales where the sales are saved
   * @param context who is selling and in which cash session, or null while the register is closed
   * @param misc who may sell a miscellaneous item and where it is written down. Without it, such a line is refused.
   * @param priceHistory the price a product had before its latest change, so a sale that was being rung up when the owner
   * changed a price keeps the price its lines show (ADR 0047). Without it, the catalog price is the only one honored.
   * @param listPricer the price a club member pays with his list (F2-06, ADR 0101). Without it, everyone pays the catalog price.
   * @param promotions the rules this register keeps and where a failure of them is written (F3-14, ADR 0144). Without it,
   * no promotion applies.
   * @param trace checks the serials and the lots a cashier chose for a controlled product (F4-16, F4-17, ADR 0148). Without
   * it, the choices are kept as they came.
   * @param coupons the coupons this register holds for the sales on the screen (F3-15, ADR 0153). Without it, a sale with
   * a coupon is refused as `coupon_unavailable`.
   * @param tables the open checks of the tables, for a sale that charges one (F4-19, ADR 0158). Without it, such a sale is
   * refused as `table_check_changed`.
   */
  constructor(
    catalog: Pick<ProductCatalog, 'findById'>,
    sales: SaleStore,
    context: () => SaleContext | null,
    misc: MiscSupport | null = null,
    priceHistory: PriceHistoryReader | null = null,
    listPricer: ListPricer | null = null,
    promotions: SalePromotionSource | null = null,
    trace: Pick<TraceabilityBook, 'problemWith'> | null = null,
    coupons: SaleCouponSource | null = null,
    tables: TableCheckSource | null = null,
  ) {
    this.#catalog = catalog;
    this.#sales = sales;
    this.#context = context;
    this.#misc = misc;
    this.#priceHistory = priceHistory;
    this.#listPricer = listPricer;
    this.#promotions = promotions;
    this.#trace = trace;
    this.#coupons = coupons;
    this.#tables = tables;
  }

  /**
   * Saves a sale as pending, priced with the catalog. Asking again with the same key returns the same sale.
   *
   * @param request the products, the quantities, and the total the customer sees
   * @returns the saved sale, `no_cash_session` if the register is closed, `catalog_changed` if a product is gone or the total
   * is not the one on the screen, or `coupon_unavailable` if its coupon is not held or another sale already used it
   * @throws MoneyError if a quantity is not valid for its product, or an amount passes the largest supported value
   * @throws Error from SQLite if the key belongs to a sale that was already resolved
   */
  save(request: PendingSaleRequest): SavePendingSaleResult {
    const alreadySaved = this.#sales.findPendingByIdempotencyKey(request.idempotencyKey);
    if (alreadySaved !== null) {
      return { status: 'saved', sale: alreadySaved };
    }
    const context = this.#context();
    if (context === null) {
      return { status: 'no_cash_session' };
    }
    const authorization = this.#authorizeMiscItems(request);
    if ('status' in authorization) {
      return authorization;
    }
    const coupon = this.#couponOf(request);
    if (coupon === 'unavailable') {
      return { status: 'coupon_unavailable' };
    }
    const overrides: PriceOverride[] = [];
    const sale = this.#price(request, overrides, coupon);
    if (sale === null) {
      return { status: 'catalog_changed' };
    }
    const controlled = this.#checkControls(request, sale);
    if (controlled !== null) {
      return controlled;
    }
    const prescribed = this.#withPrescription(request, sale);
    if ('status' in prescribed) {
      return prescribed;
    }
    const dining = this.#tableCheckOf(request);
    if (dining === 'changed') {
      return { status: 'table_check_changed' };
    }
    // The entries come first: if saving fails, the log says a price was typed and approved, and a sale that was saved
    // always has its entries, even when the screen asks again with the same key (ADR 0033).
    this.#recordMiscItems(sale, authorization.authorizedBy);
    this.#recordPriceOverrides(sale, overrides);
    this.#sales.savePendingPayment({
      ...prescribed,
      ...context,
      ...(request.customerId === undefined ? {} : { customerId: request.customerId }),
      // The cashier of the session confirmed the age, once for the whole sale (F4-20).
      ...(this.#needsAgeCheck(request) ? { ageConfirmedBy: context.cashierId } : {}),
      ...(coupon === null ? {} : { coupon: coupon.coupon }),
      ...(dining === null ? {} : { dining }),
    });
    return { status: 'saved', sale: this.#sales.findPendingByIdempotencyKey(request.idempotencyKey)! };
  }

  /**
   * Reads the promotion rules the screen applies while the sale is rung up, the same ones a save applies (F3-14). A rule
   * that cannot be read leaves the screen with none, as a save would.
   *
   * @returns the rules with their revisions, or none
   */
  promotionRules(): readonly PromotionRuleRecord[] {
    if (this.#promotions === null) {
      return [];
    }
    try {
      return this.#promotions.rules();
    } catch (error) {
      this.#promotions.failed(error);
      return [];
    }
  }

  /**
   * Reads the sales waiting to be resolved.
   *
   * @returns the pending sales, oldest first
   */
  list(): PendingSale[] {
    return this.#sales.listPending();
  }

  /**
   * Cancels a pending sale that was not paid.
   *
   * @param saleId the sale
   * @throws SaleNotFoundError if the sale does not exist
   * @throws InvalidSaleTransitionError if the sale is not pending
   */
  cancel(saleId: string): void {
    this.#sales.cancel(saleId);
  }

  /**
   * A sale with a product for adults needs the cashier to confirm the age of the buyer, and a controlled product needs its
   * serials or a lot of its own (ADR 0148). Nothing else stops a sale: a lot is never required.
   */
  #checkControls(request: PendingSaleRequest, sale: SaleToSave): Extract<SavePendingSaleResult, { status: 'age_confirmation_required' | 'serial_required' | 'serial_unavailable' | 'lot_not_found' }> | null {
    if (this.#needsAgeCheck(request) && request.ageConfirmed !== true) {
      return { status: 'age_confirmation_required' };
    }
    if (this.#trace === null) {
      return null;
    }
    for (const line of sale.lines) {
      const product = line.productId === MISC_PRODUCT_ID ? null : this.#catalog.findById(line.productId);
      if (product?.tracking === undefined) {
        continue;
      }
      const problem = this.#trace.problemWith(line.productId, line.productName, line.quantity.milli, line.choice ?? {});
      if (problem !== null) {
        return problem;
      }
    }
    return null;
  }

  /**
   * Copies the prescription to each line of a product that asks for one (F4-21, ADR 0158). A sale with such a product needs
   * it, checked as the screen checks it, and kept by the pharmacy when one of them says so.
   */
  #withPrescription(
    request: PendingSaleRequest,
    sale: SaleToSave,
  ): SaleToSave | Extract<SavePendingSaleResult, { status: 'prescription_required' | 'prescription_invalid' }> {
    const rules = sale.lines.map((line) => (line.productId === MISC_PRODUCT_ID ? undefined : this.#catalog.findById(line.productId)?.prescription));
    if (rules.every((rule) => rule === undefined)) {
      return sale;
    }
    const mustRetain = rules.includes('retained');
    if (request.prescription === undefined) {
      return { status: 'prescription_required', retained: mustRetain };
    }
    const message = prescriptionProblem(request.prescription, localDayOf(Date.now()), mustRetain);
    if (message !== null) {
      return { status: 'prescription_invalid', message };
    }
    const prescription = cleanPrescription(request.prescription);
    return { ...sale, lines: sale.lines.map((line, index) => (rules[index] === undefined ? line : { ...line, prescription })) };
  }

  /** The table whose check the sale charges; a line already charged, voided or not of the check is refused (F4-19). */
  #tableCheckOf(request: PendingSaleRequest): SaleDiningToSave | null | 'changed' {
    if (request.tableCheck === undefined) {
      return null;
    }
    const check = this.#tables?.chargeable(request.tableCheck.orderId, request.tableCheck.lineIds) ?? null;
    if (check === null || !sameDishes(check.lines, request.lines)) {
      return 'changed';
    }
    const { tableId, tableName, covers } = check;
    return { orderId: request.tableCheck.orderId, tableId, tableName, covers, lineIds: request.tableCheck.lineIds };
  }

  /** The coupon of the sale, if it has one; a use this register does not hold, or that a sale already used, is refused. */
  #couponOf(request: PendingSaleRequest): SaleCouponUse | null | 'unavailable' {
    if (request.couponRedemptionId === undefined) {
      return null;
    }
    const use = this.#coupons?.use(request.couponRedemptionId) ?? null;
    return use === null || this.#sales.isCouponUsed(request.couponRedemptionId) ? 'unavailable' : use;
  }

  #needsAgeCheck(request: PendingSaleRequest): boolean {
    return request.lines.some((line) => 'productId' in line && this.#catalog.findById(line.productId)?.ageRestricted === true);
  }

  /** A price typed by hand needs the owner: the owner signed in, or the PIN of the owner when a cashier sells it. */
  #authorizeMiscItems(request: PendingSaleRequest): { authorizedBy: string | null } | Extract<SavePendingSaleResult, { status: 'authorization_required' | 'wrong_pin' | 'locked' }> {
    if (!request.lines.some((line) => 'miscellaneous' in line)) {
      return { authorizedBy: null };
    }
    const user = this.#misc?.auth.currentUser() ?? null;
    if (this.#misc === null || user === null) {
      throw new Error('A miscellaneous item needs a person signed in');
    }
    if (user.role === 'owner') {
      return { authorizedBy: user.id };
    }
    if (request.ownerPin === undefined || request.ownerPin === '') {
      return { status: 'authorization_required' };
    }
    const result = this.#misc.auth.authorizeWithOwnerPin(request.ownerPin);
    return result.status === 'ok' ? { authorizedBy: result.owner.id } : result;
  }

  #recordMiscItems(sale: SaleToSave, authorizedBy: string | null): void {
    const user = this.#misc?.auth.currentUser();
    if (this.#misc === null || user === null || user === undefined || authorizedBy === null) {
      return;
    }
    for (const line of sale.lines.filter((candidate) => candidate.productId === MISC_PRODUCT_ID)) {
      this.#misc.audit.record({
        userId: user.id,
        action: 'sale.misc_item',
        entity: 'sale',
        entityId: sale.saleId,
        detail: `${line.productName}, ${line.quantity.milli} thousandths at ${line.unitPriceE4} ten-thousandths each; approved by ${authorizedBy}`,
      });
    }
  }

  /** Leaves in the audit log every line charged at a price that is not the one of the catalog, with who did it. */
  #recordPriceOverrides(sale: SaleToSave, overrides: readonly PriceOverride[]): void {
    const user = this.#misc?.auth.currentUser();
    if (this.#misc === null || user === null || user === undefined) {
      return;
    }
    for (const override of overrides) {
      this.#misc.audit.record({
        userId: user.id,
        action: 'sale.price_override',
        entity: 'sale',
        entityId: sale.saleId,
        detail: `${override.productName} (${override.productId}): catalog ${override.catalogPriceE4}, charged ${override.salePriceE4} ten-thousandths, for this sale only`,
      });
    }
  }

  #price(request: PendingSaleRequest, overrides: PriceOverride[] = [], coupon: SaleCouponUse | null = null): SaleToSave | null {
    const lines: SaleLineToSave[] = [];
    // Whether promotions may touch each line: never one whose price is already special (ADR 0144).
    const promotable: boolean[] = [];
    for (const requested of request.lines) {
      if ('miscellaneous' in requested) {
        lines.push(this.#miscLine(requested.miscellaneous, requested.quantityMilli));
        promotable.push(false);
        continue;
      }
      const { productId, quantityMilli } = requested;
      const product = this.#catalog.findById(productId);
      if (product === null) {
        return null;
      }
      if (requested.packagingId !== undefined) {
        const line = this.#packagingLine(request, product, requested.packagingId, quantityMilli, requested);
        if (line === null) {
          return null;
        }
        // A package carries no options: they are chosen for one unit at a time (ADR 0152).
        const composition = requested.modifierOptionIds?.length ? null : compositionOf(product, [], quantityMilli);
        if (composition === null) {
          return null;
        }
        const packaging = product.packagings?.find((candidate) => candidate.id === requested.packagingId);
        promotable.push(packaging?.packagePriceCents === null && !this.#hasListPrice(request, product));
        lines.push({ ...line, ...choiceOf(requested, product), ...composition.fields });
        continue;
      }
      // A member pays the price of his list; the main process works it out again, so the screen cannot choose it.
      const listPriceE4 = request.customerId === undefined ? null : (this.#listPricer?.listPrice(request.customerId, product) ?? null);
      const basePriceE4 = listPriceE4 ?? product.unitPriceE4;
      const honored = requested.saleUnitPriceE4 ?? this.#honoredPrice(productId, basePriceE4, requested.unitPriceE4);
      if (honored === null) {
        return null;
      }
      const composition = compositionOf(product, requested.modifierOptionIds ?? [], quantityMilli);
      if (composition === null) {
        return null;
      }
      // The options add their price to each unit; the price seen and the one typed by hand are of the product alone.
      const unitPriceE4 = honored + composition.extraE4;
      if (requested.saleUnitPriceE4 !== undefined && requested.saleUnitPriceE4 !== basePriceE4) {
        overrides.push({ productId, productName: product.name, catalogPriceE4: basePriceE4, salePriceE4: requested.saleUnitPriceE4 });
      }
      const quantity = quantityOf(quantityMilli, product.unit);
      promotable.push(requested.saleUnitPriceE4 === undefined && (listPriceE4 === null || listPriceE4 === product.unitPriceE4));
      lines.push({
        id: uuidV7(),
        productId,
        productName: product.name,
        quantity,
        unitPriceE4,
        totals: lineTotals(unitPriceE4, quantity, product.taxRate),
        ...choiceOf(requested, product),
        ...composition.fields,
      });
    }
    const promoted = this.#promote(lines, promotable, coupon);
    const { subtotalCents, taxCents, totalCents } = saleTotals(promoted.map((line) => line.totals));
    if (totalCents !== request.expectedTotalCents) {
      return null;
    }
    return { saleId: uuidV7(), idempotencyKey: request.idempotencyKey, lines: promoted, subtotalCents, taxCents, totalCents };
  }

  #hasListPrice(request: PendingSaleRequest, product: CatalogProduct): boolean {
    const listPriceE4 = request.customerId === undefined ? null : (this.#listPricer?.listPrice(request.customerId, product) ?? null);
    return listPriceE4 !== null && listPriceE4 !== product.unitPriceE4;
  }

  /**
   * Applies the promotions in force to the lines they may touch, as the screen did (F3-14, ADR 0144). A failure never
   * stops the sale: the lines keep their price and the failure is written down (fail open).
   */
  #promote(lines: readonly SaleLineToSave[], promotable: readonly boolean[], coupon: SaleCouponUse | null): SaleLineToSave[] {
    if (this.#promotions === null && coupon === null) {
      return [...lines];
    }
    const source = this.#promotions;
    // The coupon adds its rule, or unlocks one this register keeps, the same way the screen added it (F3-15, ADR 0153).
    const rules = [...this.promotionRules(), ...(coupon?.rules ?? [])];
    const promoted = applySalePromotions(
      lines.map((line, index) => ({
        lineId: line.id,
        productId: line.productId,
        unitPriceE4: line.unitPriceE4,
        extraE4: modifiersE4(line.modifiers),
        quantity: line.quantity,
        taxRate: line.totals.taxRate,
        promotable: promotable[index]!,
      })),
      rules,
      new Date().toISOString(),
      (error) => source?.failed(error),
      coupon?.unlockedRuleIds ?? [],
    );
    return lines.map((line, index) => {
      const { totals, promotion } = promoted[index]!;
      return promotion === null ? line : { ...line, totals, promotion };
    });
  }

  /**
   * Prices a line sold in a package (E1-71, ADR 0106). A package with its own price is charged that price spread over its
   * units, never a club list or a one-time price; without one, its units are priced as any line of the product. The
   * quantity stays in the base unit and must be whole packages.
   *
   * @returns the line, or null when the packaging is gone, the quantity is not whole packages, or the price is not one the
   * register would charge
   */
  #packagingLine(
    request: PendingSaleRequest,
    product: CatalogProduct,
    packagingId: string,
    quantityMilli: number,
    requested: { readonly unitPriceE4?: number; readonly saleUnitPriceE4?: number },
  ): SaleLineToSave | null {
    const packaging = product.packagings?.find((candidate) => candidate.id === packagingId);
    if (packaging === undefined || quantityMilli % packaging.unitsMilli !== 0 || requested.saleUnitPriceE4 !== undefined) {
      return null;
    }
    let unitPriceE4: number | null;
    if (packaging.packagePriceCents === null) {
      const listPriceE4 = request.customerId === undefined ? null : (this.#listPricer?.listPrice(request.customerId, product) ?? null);
      unitPriceE4 = this.#honoredPrice(product.id, listPriceE4 ?? product.unitPriceE4, requested.unitPriceE4);
    } else {
      unitPriceE4 = packagingUnitPriceE4(packaging, product.unit, product.unitPriceE4);
    }
    if (unitPriceE4 === null) {
      return null;
    }
    const quantity = quantityOf(quantityMilli, product.unit);
    return {
      id: uuidV7(),
      productId: product.id,
      productName: product.name,
      quantity,
      unitPriceE4,
      totals: lineTotals(unitPriceE4, quantity, product.taxRate),
      packaging: { name: packaging.name, unitsMilli: packaging.unitsMilli },
    };
  }

  /**
   * The price of a line is the one of the catalog, except when the owner changed it while the sale was being rung up: then
   * the price the cashier saw is honored, but only if it is the one the owner replaced. Any other price is not one the
   * owner ever approved, so the sale is not saved.
   */
  #honoredPrice(productId: string, catalogPrice: number, seenPrice: number | undefined): number | null {
    if (seenPrice === undefined || seenPrice === catalogPrice) {
      return catalogPrice;
    }
    return this.#priceHistory?.previousPriceOf(productId) === seenPrice ? seenPrice : null;
  }

  #miscLine({ name, unitPriceE4 }: { readonly name: string; readonly unitPriceE4: number }, quantityMilli: number): SaleLineToSave {
    const quantity = quantityOf(quantityMilli, 'piece');
    return {
      id: uuidV7(),
      productId: MISC_PRODUCT_ID,
      productName: name,
      quantity,
      unitPriceE4,
      totals: lineTotals(unitPriceE4, quantity, taxRateOf('rate', MISC_TAX_RATE_BP)),
    };
  }
}

/** What selling a miscellaneous item needs besides the catalog: who is signed in, who can approve, and where it is written down. */
interface PriceOverride {
  readonly productId: string;
  readonly productName: string;
  readonly catalogPriceE4: number;
  readonly salePriceE4: number;
}

/** Where the promotions of a sale come from, and where a failure of them goes (F3-14, ADR 0144). */
export interface SalePromotionSource {
  /** @returns the rules this register keeps, with their revisions */
  rules(): readonly PromotionRuleRecord[];
  /** Writes down that the promotions could not be applied, so the sale went at its prices. */
  failed(error: unknown): void;
}

/** The coupons this register holds for the sales on the screen (F3-15, ADR 0153). */
export interface SaleCouponSource {
  /** @returns what the sale saves and adds to its promotions, or null when the use is not held */
  use(redemptionId: string): SaleCouponUse | null;
}

/** The open checks of the tables, which a sale may charge (F4-19, ADR 0158). */
export interface TableCheckSource {
  /**
   * @returns the table of the check and what those lines hold when it is open and every line is of it, sent to the
   *   kitchen or not, and neither charged nor voided; null otherwise
   */
  chargeable(orderId: string, lineIds: readonly string[]): ChargeableCheck | null;
}

/** The table of a check and the dishes of the lines a sale charges. */
export interface ChargeableCheck {
  readonly tableId: string;
  readonly tableName: string;
  readonly covers: number;
  readonly lines: readonly { readonly productId: string; readonly modifierOptionIds: readonly string[]; readonly quantityMilli: number }[];
}

/** Prices a product for a customer of the club (F2-06). */
export interface ListPricer {
  /** @returns the price of the list of the customer, or null when the customer pays the catalog price */
  listPrice(customerId: string, product: { readonly id: string; readonly unitPriceE4: number; readonly taxRate: CatalogProduct['taxRate'] }): number | null;
}

export interface MiscSupport {
  readonly auth: Pick<AuthService, 'currentUser' | 'authorizeWithOwnerPin'>;
  readonly audit: Pick<AuditLog, 'record'>;
}

/**
 * Tells whether a sale holds exactly the dishes of the lines of a check it charges: the same products with the same
 * options in the same quantities, however the screen grouped them (F4-19).
 */
function sameDishes(checkLines: ChargeableCheck['lines'], saleLines: PendingSaleRequest['lines']): boolean {
  const count = (entries: readonly { readonly key: string; readonly milli: number }[]): Map<string, number> => {
    const totals = new Map<string, number>();
    for (const { key, milli } of entries) {
      totals.set(key, (totals.get(key) ?? 0) + milli);
    }
    return totals;
  };
  const keyOf = (productId: string, optionIds: readonly string[]): string => `${productId}+${[...optionIds].sort().join('+')}`;
  if (saleLines.some((line) => 'miscellaneous' in line || line.packagingId !== undefined)) {
    return false;
  }
  const fromCheck = count(checkLines.map((line) => ({ key: keyOf(line.productId, line.modifierOptionIds), milli: line.quantityMilli })));
  const fromSale = count(
    saleLines.map((line) => ('productId' in line ? { key: keyOf(line.productId, line.modifierOptionIds ?? []), milli: line.quantityMilli } : { key: '', milli: 0 })),
  );
  return fromCheck.size === fromSale.size && [...fromCheck].every(([key, milli]) => fromSale.get(key) === milli);
}

/**
 * Works out what a line of a product is made of: the options chosen, checked against its groups, and what the whole line
 * takes out of each ingredient (F4-13, F4-14, ADR 0152). A product without recipe or groups gives nothing, so it sells as
 * it always did.
 *
 * @param product the product of the catalog
 * @param optionIds the options the cashier chose
 * @param quantityMilli the quantity of the line
 * @returns what the options add to each unit and the fields of the line, or null when the choice is not one the product
 *   accepts, such as an option that is gone
 */
function compositionOf(
  product: CatalogProduct,
  optionIds: readonly string[],
  quantityMilli: number,
): { readonly extraE4: number; readonly fields: Pick<SaleLineToSave, 'modifiers' | 'madeToOrder' | 'ingredients'> } | null {
  const groups = product.modifierGroups ?? [];
  const recipe = product.recipe ?? [];
  if (groups.length === 0 && recipe.length === 0) {
    return optionIds.length === 0 ? { extraE4: 0, fields: {} } : null;
  }
  const selection = selectModifiers(groups, optionIds);
  if ('problem' in selection) {
    return null;
  }
  const chosen = new Set(optionIds);
  const options = groups.flatMap((group) => group.options).filter((option) => chosen.has(option.id));
  const ingredients = lineIngredientsOf(recipe, options, quantityMilli);
  return {
    extraE4: modifiersE4(selection.modifiers),
    fields: {
      ...(selection.modifiers.length === 0 ? {} : { modifiers: selection.modifiers }),
      ...(recipe.length === 0 ? {} : { madeToOrder: true as const }),
      ...(ingredients.length === 0 ? {} : { ingredients }),
    },
  };
}

/**
 * What the cashier chose for a line of a controlled product, as the sale keeps it; nothing for any other product, so a
 * screen that sends a choice for a plain product changes nothing (ADR 0148).
 *
 * @param requested the line as the screen sent it
 * @param product the product of the catalog
 * @returns `{ choice }` or nothing
 */
function choiceOf(
  requested: { readonly serialNumbers?: readonly string[]; readonly lotId?: string },
  product: CatalogProduct,
): Pick<SaleLineToSave, 'choice'> {
  if (product.tracking === 'serial') {
    return { choice: { serialNumbers: requested.serialNumbers ?? [] } };
  }
  if (product.tracking === 'lot' && requested.lotId !== undefined) {
    return { choice: { lotId: requested.lotId } };
  }
  return {};
}
