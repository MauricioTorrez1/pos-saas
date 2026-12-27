import type { LineTotals, Quantity } from '@pos-saas/money';

import type { LineIngredient, SaleModifier } from '../../shared/composition';
import type { SalePrescription } from '../../shared/prescription';
import type { LinePromotion } from '../../shared/promotions';

/**
 * How a customer can pay. A card payment keeps its authorization code or the folio of the terminal, never card data.
 * `card_manual` is a card charged on the standalone terminal, with the folio typed by the cashier (RF-016).
 */
// `account` is the part left on the customer's credit and `layaway` what a layaway already collected; neither counts in
// the cut, because no money came in when the sale was completed (ADR 0097).
export const PAYMENT_METHODS = ['cash', 'transfer', 'card', 'card_manual', 'account', 'layaway', 'points'] as const;

/** One of the ways to pay. */
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

/**
 * One part of what a sale was paid with. The amounts of all the parts add up to the total of the sale, so a cash part
 * is what the cash paid and never what the customer handed over (the change is not part of the sale).
 */
export interface SalePayment {
  readonly method: PaymentMethod;
  /** What this part paid, in cents. Always positive. */
  readonly amountCents: number;
  /** The reference of a transfer or the authorization code of a card. Cash has none. */
  readonly reference: string | null;
  /**
   * The folio the register gave a card typed on the terminal (E1-83, ADR 0126), such as `TLAPC10000001`. It is given when
   * the sale is completed; every other method, and a card paid before 0.2.39, has none.
   */
  readonly localFolio?: string | null;
}

/** One product of a sale. It keeps its name and price, so the sale reads the same after the catalog changes. */
export interface SaleLineToSave {
  /** UUIDv7 of the line. */
  readonly id: string;
  readonly productId: string;
  readonly productName: string;
  readonly quantity: Quantity;
  /** Price per unit with VAT, in ten-thousandths of a peso. */
  readonly unitPriceE4: number;
  /** Its base, its VAT, its total, and the rate it was sold at. */
  readonly totals: LineTotals;
  /** The package it was sold in, such as «Paquete de 100» of 100 pieces (E1-71). The quantity is still in the base unit. */
  readonly packaging?: { readonly name: string; readonly unitsMilli: number };
  /**
   * What the promotions did to the line (F3-14, ADR 0144): its amount before them and each rule with its revision and
   * discount. `totals` is already after them. Absent for a line promotions may not touch, such as one at a price typed
   * for this sale, and for every sale before 0.2.44.
   */
  readonly promotion?: LinePromotion;
  /**
   * What the cashier chose for a controlled product (F4-16, F4-17, ADR 0148): the serials of a serialized one, or the lot
   * to take first. Absent for every other line.
   */
  readonly choice?: { readonly serialNumbers?: readonly string[]; readonly lotId?: string };
  /**
   * The options the customer chose, such as a topping, with the names and prices they had (F4-14, ADR 0152). Their prices
   * are already in `unitPriceE4`. Absent for a line without them.
   */
  readonly modifiers?: readonly SaleModifier[];
  /**
   * True for a product made when it is sold, such as a crepe: its own stock never moves, its ingredients do (F4-13).
   * Absent for every other line.
   */
  readonly madeToOrder?: true;
  /** What the whole line takes out of each ingredient: of its recipe and of its options. Absent when it takes nothing. */
  readonly ingredients?: readonly LineIngredient[];
  /** The medical prescription of a product that asks for one (F4-21, ADR 0157). Absent for every other line. */
  readonly prescription?: SalePrescription;
}

/** The open check of a table a sale charges (F4-19, ADR 0157): completing the sale marks those lines charged. */
export interface SaleDiningToSave {
  readonly orderId: string;
  readonly tableId: string;
  readonly tableName: string;
  readonly covers: number;
  /** The lines of the check the sale charges. */
  readonly lineIds: readonly string[];
}

/** A sale with everything that has to be on disk before anything is charged. The ticket layout arrives with E1-13. */
export interface SaleToSave {
  /** UUIDv7 of the sale. It stays the same across payment attempts. */
  readonly saleId: string;
  /** New for every payment attempt, and the same for every retry of that attempt. */
  readonly idempotencyKey: string;
  readonly lines: readonly SaleLineToSave[];
  /** The base without VAT, in cents. */
  readonly subtotalCents: number;
  /** The VAT, in cents. */
  readonly taxCents: number;
  /** Positive amount to collect, in cents. */
  readonly totalCents: number;
  /** The cash session the sale was made in, so the cut can count it. */
  readonly cashSessionId?: string;
  /** Who made the sale. */
  readonly cashierId?: string;
  /** The customer attached to the sale, if any (F2-04). */
  readonly customerId?: string;
  /** The cashier who confirmed the age of the buyer, when the sale has a restricted product (F4-20, ADR 0148). */
  readonly ageConfirmedBy?: string;
  /** The coupon the sale used, which the core counts once by its use (F3-15, ADR 0153). */
  readonly coupon?: SaleCouponToSave;
  /** The table whose check the sale charges, when it comes from one (F4-19). */
  readonly dining?: SaleDiningToSave;
}

/** The coupon of a sale, as it is saved and sent to the core. */
export interface SaleCouponToSave {
  readonly redemptionId: string;
  readonly couponId: string;
  readonly code: string;
  readonly couponRevision: number;
  /** True when the register accepted it without internet. */
  readonly offline: boolean;
}

/** How the customer pays one attempt: at the counter with cash and transfers, or on the card terminal. */
export type CheckoutPayment =
  | {
      readonly kind: 'in_person';
      /** The parts, which must add up to the total. */
      readonly payments: readonly SalePayment[];
      /** Cash to give back, for the ticket and the screen. */
      readonly changeCents: number;
    }
  | { readonly kind: 'card' };

/** The sale as checkout needs it: what gets saved, and how the customer pays this attempt. */
export interface SaleToCheckout extends SaleToSave {
  readonly payment: CheckoutPayment;
}

/** What completing a sale gives back. */
export interface CompletedSale {
  /** The number of the sale in this register, starting at 1 and without gaps. Only completed sales have one. */
  readonly folio: number;
  /** When it was completed, in ISO 8601. */
  readonly completedAt: string;
  /** The past day a backdated capture put it on, or null (or absent) when it was sold that same day (E1-60). */
  readonly businessDay?: string | null;
  /** The payments as they were written, with the local folio of each card (E1-83). Absent in the in-memory recorder. */
  readonly payments?: readonly SalePayment[];
}

/** A completed sale read back from the database, with everything a ticket needs. */
export interface CompletedSaleRecord extends CompletedSale {
  readonly sale: SaleToSave;
  readonly payments: readonly SalePayment[];
}

/** A sale that was already completed. Checking it out again could charge the customer twice. */
export class SaleAlreadyCompletedError extends Error {
  /** @param saleId the sale that is already completed */
  constructor(saleId: string) {
    super(`Sale ${saleId} is already completed`);
    this.name = 'SaleAlreadyCompletedError';
  }
}

/**
 * Where checkout saves a sale before and after charging it (ADR 0010). Both methods are synchronous
 * because `LocalStore` is: when one returns, the change is on disk.
 */
export interface SaleRecorder {
  /**
   * Saves the sale as `pending_payment`. A sale that is still pending can be saved again, so the cashier
   * can try another payment method after a declined card.
   *
   * @param sale the sale about to be charged
   * @throws SaleAlreadyCompletedError if the sale was already completed
   */
  savePendingPayment(sale: SaleToSave): void;

  /**
   * Marks a pending sale as `completed`, with all its payments in the same transaction.
   *
   * @param saleId the sale that was paid
   * @param payments the parts it was paid with, which must add up to its total
   * @returns the folio the sale got and when it was completed, for the ticket
   */
  markCompleted(saleId: string, payments: readonly SalePayment[]): CompletedSale;
}
