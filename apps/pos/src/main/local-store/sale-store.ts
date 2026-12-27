import type { StatementSync } from 'node:sqlite';

import { taxRateOf, type TaxFactor, type Unit } from '@pos-saas/money';

import type { LineIngredient, SaleModifier } from '../../shared/composition';
import type { PendingSale, PendingSaleLine } from '../../shared/pos-api';
import type { SalePrescription } from '../../shared/prescription';
import type { AppliedPromotion } from '../../shared/promotions';
import {
  SaleAlreadyCompletedError,
  type CompletedSale,
  type CompletedSaleRecord,
  type SaleLineToSave,
  type SalePayment,
  type SaleRecorder,
  type SaleToSave,
} from '../checkout/sale-recorder';
import { assertSaleTransition, InvalidSaleTransitionError, type SaleStatus } from '../checkout/sale-state-machine';
import { INSERT_STOCK_MOVEMENT_SQL, postWith } from '../inventory/stock-store';
import { localDayOf, momentOnDay } from '../reports/period';
import { SyncOutbox } from '../sync/sync-outbox';
import { TraceabilityBook, wireTrace, type LineTrace } from '../traceability/traceability-book';
import { uuidV7 } from '../uuid-v7';
import { CardFolioBook } from './card-folio-book';
import type { LocalStore } from './local-store';

/** No sale of this business has that id. */
export class SaleNotFoundError extends Error {
  /** @param saleId the sale that was asked for */
  constructor(saleId: string) {
    super(`Sale ${saleId} does not exist`);
    this.name = 'SaleNotFoundError';
  }
}

interface SaleStateRow {
  readonly status: SaleStatus;
  readonly total_cents: number;
}

interface PendingSaleRow {
  readonly id: string;
  readonly occurred_at: string;
  readonly total_cents: number;
}

interface SaleRow {
  readonly id: string;
  readonly idempotency_key: string;
  readonly subtotal_cents: number;
  readonly tax_cents: number;
  readonly total_cents: number;
}

interface CompletedRow extends SaleRow {
  readonly folio: number;
  readonly resolved_at: string;
  readonly business_day: string | null;
}

interface PaymentRow {
  readonly method: SalePayment['method'];
  readonly amount_cents: number;
  readonly reference: string | null;
  readonly local_folio: string | null;
}

interface SavedLineRow {
  readonly id: string;
  readonly product_id: string;
  readonly product_name: string;
  readonly unit: Unit;
  readonly quantity_milli: number;
  readonly unit_price_e4: number;
  readonly tax_factor: TaxFactor;
  readonly tax_rate_bp: number;
  readonly subtotal_cents: number;
  readonly tax_cents: number;
  readonly line_total_cents: number;
  readonly packaging_name: string | null;
  readonly packaging_units_milli: number | null;
  readonly promotion_base_cents: number | null;
  readonly made_to_order: number;
}

interface ModifierRow {
  readonly sale_line_id: string;
  readonly option_id: string;
  readonly group_name: string;
  readonly option_name: string;
  readonly price_cents: number;
}

interface IngredientRow {
  readonly sale_line_id: string;
  readonly product_id: string;
  readonly unit: Unit;
  readonly quantity_milli: number;
}

interface PromotionRow {
  readonly sale_line_id: string;
  readonly rule_id: string;
  readonly rule_revision: number;
  readonly rule_name: string;
  readonly discount_cents: number;
}

interface PendingLineRow {
  readonly id: string;
  readonly product_name: string;
  readonly unit: Unit;
  readonly quantity_milli: number;
  readonly unit_price_e4: number;
  readonly line_total_cents: number;
  readonly packaging_name: string | null;
  readonly packaging_units_milli: number | null;
}

/** Runs inside the transaction that completes a sale. */
export type SaleCompletionListener = (saleId: string, payments: readonly SalePayment[], completedAt: string) => void;

/**
 * Keeps the sales of one business in the local database. Every change of state is one transaction: if the register
 * dies halfway, the sale is left exactly as it was (ADR 0010, ADR 0025).
 */
export class SaleStore implements SaleRecorder {
  readonly #store: LocalStore;
  readonly #tenantId: string;
  readonly #findState: StatementSync;
  readonly #listPending: StatementSync;
  readonly #findPendingByKey: StatementSync;
  readonly #linesOf: StatementSync;
  readonly #findPendingSale: StatementSync;
  readonly #fullLinesOf: StatementSync;
  readonly #insertSale: StatementSync;
  readonly #insertLine: StatementSync;
  readonly #insertPromotion: StatementSync;
  readonly #promotionsOf: StatementSync;
  readonly #insertModifier: StatementSync;
  readonly #insertIngredient: StatementSync;
  readonly #modifiersOf: StatementSync;
  readonly #ingredientsOf: StatementSync;
  readonly #insertPayment: StatementSync;
  readonly #resolve: StatementSync;
  readonly #complete: StatementSync;
  readonly #insertStock: StatementSync;
  readonly #stockLines: StatementSync;
  readonly #nextFolio: StatementSync;
  readonly #findLastCompleted: StatementSync;
  readonly #findCompleted: StatementSync;
  readonly #paymentsOf: StatementSync;
  readonly #sessionOf: StatementSync;
  readonly #findTotals: StatementSync;
  readonly #sessionDay: StatementSync;
  readonly #insertCoupon: StatementSync;
  readonly #couponOf: StatementSync;
  readonly #completedWithCoupon: StatementSync;
  readonly #insertPrescription: StatementSync;
  readonly #prescriptionsOf: StatementSync;
  readonly #insertDining: StatementSync;
  readonly #insertDiningLine: StatementSync;
  readonly #diningOf: StatementSync;
  readonly #outbox: SyncOutbox;
  readonly #trace: TraceabilityBook;
  #cardFolios: CardFolioBook;
  #completionListener: SaleCompletionListener | null = null;

  /**
   * @param store the open local database
   * @param tenantId the business whose sales this store sees
   */
  constructor(store: LocalStore, tenantId: string) {
    this.#store = store;
    this.#tenantId = tenantId;
    this.#outbox = new SyncOutbox(store, tenantId);
    this.#trace = new TraceabilityBook(store, tenantId);
    this.#cardFolios = new CardFolioBook(store, tenantId);
    this.#findTotals = store.prepare('SELECT id, idempotency_key, subtotal_cents, tax_cents, total_cents FROM sale WHERE tenant_id = ? AND id = ?');
    this.#insertCoupon = store.prepare(
      'INSERT INTO sale_coupon (sale_id, tenant_id, redemption_id, coupon_id, code, coupon_revision, offline) VALUES (?, ?, ?, ?, ?, ?, ?)',
    );
    this.#couponOf = store.prepare('SELECT redemption_id, coupon_id, code, coupon_revision, offline FROM sale_coupon WHERE tenant_id = ? AND sale_id = ?');
    this.#completedWithCoupon = store.prepare(
      "SELECT 1 FROM sale_coupon c JOIN sale s ON s.id = c.sale_id WHERE c.tenant_id = ? AND c.redemption_id = ? AND s.status = 'completed' LIMIT 1",
    );
    this.#insertPrescription = store.prepare(`
      INSERT INTO sale_line_prescription (sale_line_id, tenant_id, sale_id, doctor_name, doctor_license, issued_on, folio, retained)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    this.#prescriptionsOf = store.prepare(
      'SELECT sale_line_id, doctor_name, doctor_license, issued_on, folio, retained FROM sale_line_prescription WHERE tenant_id = ? AND sale_id = ?',
    );
    this.#insertDining = store.prepare('INSERT INTO sale_dining (sale_id, tenant_id, order_id, table_id, table_name, covers) VALUES (?, ?, ?, ?, ?, ?)');
    this.#insertDiningLine = store.prepare('INSERT INTO sale_dining_line (sale_id, line_id) VALUES (?, ?)');
    this.#diningOf = store.prepare('SELECT order_id, table_id, table_name, covers FROM sale_dining WHERE tenant_id = ? AND sale_id = ?');
    this.#sessionOf = store.prepare('SELECT cash_session_id, cashier_id, business_day, customer_id FROM sale WHERE tenant_id = ? AND id = ?');
    this.#sessionDay = store.prepare('SELECT business_day, session_day FROM cash_session WHERE tenant_id = ? AND id = ?');
    this.#findState = store.prepare('SELECT status, total_cents FROM sale WHERE tenant_id = ? AND id = ?');
    this.#listPending = store.prepare(`
      SELECT id, occurred_at, total_cents FROM sale WHERE tenant_id = ? AND status = 'pending_payment' ORDER BY id
    `);
    this.#findPendingByKey = store.prepare(`
      SELECT id, occurred_at, total_cents FROM sale
      WHERE tenant_id = ? AND idempotency_key = ? AND status = 'pending_payment'
    `);
    this.#linesOf = store.prepare(`
      SELECT id, product_name, unit, quantity_milli, unit_price_e4, line_total_cents, packaging_name, packaging_units_milli
      FROM sale_line WHERE tenant_id = ? AND sale_id = ? ORDER BY line_number
    `);
    this.#findPendingSale = store.prepare(`
      SELECT id, idempotency_key, subtotal_cents, tax_cents, total_cents FROM sale
      WHERE tenant_id = ? AND id = ? AND status = 'pending_payment'
    `);
    this.#fullLinesOf = store.prepare(`
      SELECT id, product_id, product_name, unit, quantity_milli, unit_price_e4, tax_factor, tax_rate_bp, subtotal_cents,
        tax_cents, line_total_cents, packaging_name, packaging_units_milli, promotion_base_cents, made_to_order
      FROM sale_line WHERE tenant_id = ? AND sale_id = ? ORDER BY line_number
    `);
    this.#promotionsOf = store.prepare(`
      SELECT sale_line_id, rule_id, rule_revision, rule_name, discount_cents FROM sale_line_promotion
      WHERE tenant_id = ? AND sale_id = ? ORDER BY sale_line_id, position
    `);
    this.#insertPromotion = store.prepare(`
      INSERT INTO sale_line_promotion (sale_line_id, position, tenant_id, sale_id, rule_id, rule_revision, rule_name, discount_cents)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    this.#insertModifier = store.prepare(`
      INSERT INTO sale_line_modifier (sale_line_id, position, tenant_id, sale_id, option_id, group_name, option_name, price_cents)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    this.#insertIngredient = store.prepare(`
      INSERT INTO sale_line_ingredient (sale_line_id, product_id, tenant_id, sale_id, position, unit, quantity_milli)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    this.#modifiersOf = store.prepare(`
      SELECT sale_line_id, option_id, group_name, option_name, price_cents FROM sale_line_modifier
      WHERE tenant_id = ? AND sale_id = ? ORDER BY sale_line_id, position
    `);
    this.#ingredientsOf = store.prepare(`
      SELECT sale_line_id, product_id, unit, quantity_milli FROM sale_line_ingredient
      WHERE tenant_id = ? AND sale_id = ? ORDER BY sale_line_id, position
    `);
    this.#insertSale = store.prepare(`
      INSERT INTO sale (id, tenant_id, idempotency_key, status, subtotal_cents, tax_cents, total_cents, occurred_at,
        cash_session_id, cashier_id, business_day, business_at, customer_id)
      VALUES (?, ?, ?, 'pending_payment', ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    this.#insertLine = store.prepare(`
      INSERT INTO sale_line (id, tenant_id, sale_id, line_number, product_id, product_name, unit, quantity_milli,
        unit_price_e4, tax_factor, tax_rate_bp, subtotal_cents, tax_cents, line_total_cents, packaging_name, packaging_units_milli,
        promotion_base_cents, made_to_order)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    this.#insertPayment = store.prepare(`
      INSERT INTO payment (id, tenant_id, sale_id, method, amount_cents, reference, local_folio, recorded_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    this.#resolve = store.prepare('UPDATE sale SET status = ?, resolved_at = ? WHERE tenant_id = ? AND id = ?');
    this.#complete = store.prepare(`
      UPDATE sale SET status = 'completed', resolved_at = ?, folio = ? WHERE tenant_id = ? AND id = ?
    `);
    this.#insertStock = store.prepare(INSERT_STOCK_MOVEMENT_SQL);
    // A line made to order takes its ingredients instead of itself (F4-13, ADR 0152).
    this.#stockLines = store.prepare('SELECT id, product_id, quantity_milli FROM sale_line WHERE tenant_id = ? AND sale_id = ? AND made_to_order = 0');
    this.#nextFolio = store.prepare('SELECT coalesce(max(folio), 0) + 1 AS next FROM sale WHERE tenant_id = ?');
    this.#findLastCompleted = store.prepare(`
      SELECT id, idempotency_key, subtotal_cents, tax_cents, total_cents, folio, resolved_at, business_day FROM sale
      WHERE tenant_id = ? AND status = 'completed' ORDER BY folio DESC LIMIT 1
    `);
    this.#findCompleted = store.prepare(`
      SELECT id, idempotency_key, subtotal_cents, tax_cents, total_cents, folio, resolved_at FROM sale
      WHERE tenant_id = ? AND id = ? AND status = 'completed'
    `);
    this.#paymentsOf = store.prepare(`
      SELECT method, amount_cents, reference, local_folio FROM payment WHERE tenant_id = ? AND sale_id = ? ORDER BY rowid
    `);  }

  /**
   * Sets where the local folios of the cards get the name of the business and the code of the register (E1-83). Until
   * then a card gets `CAJA` and the provisional register `T1`, which only tests see.
   *
   * @param book the book of local folios this register uses
   */
  useCardFolios(book: CardFolioBook): void {
    this.#cardFolios = book;
  }

  /**
   * {@inheritDoc SaleRecorder.savePendingPayment}
   *
   * @throws InvalidSaleTransitionError if the sale was cancelled
   */
  savePendingPayment(sale: SaleToSave): void {
    this.#store.transaction(() => {
      const existing = this.#findState.get(this.#tenantId, sale.saleId) as unknown as SaleStateRow | undefined;
      if (existing === undefined) {
        this.#insert(sale);
      } else {
        assertStillPending(sale.saleId, existing.status);
      }
    });
  }

  /**
   * Names who writes what a completed sale does outside the sale itself, such as the points of the club (F2-06). It runs
   * inside the transaction that completes the sale, after the payments are written, so if it fails nothing is completed.
   *
   * @param listener what to run, or null to stop
   */
  onCompleted(listener: SaleCompletionListener | null): void {
    this.#completionListener = listener;
  }

  /**
   * Reads the customer a sale was made for (F2-09).
   *
   * @param saleId the sale
   * @returns the customer, or null if the sale has none or does not exist
   */
  customerOf(saleId: string): string | null {
    const row = this.#sessionOf.get(this.#tenantId, saleId) as { customer_id: string | null } | undefined;
    return row?.customer_id ?? null;
  }

  /**
   * {@inheritDoc SaleRecorder.markCompleted}
   *
   * Every payment and the new state are written together, and a payment only exists for a completed sale, so a cash-up
   * that adds payments cannot count a pending sale. The database refuses payments that do not add up to the total.
   *
   * @throws SaleNotFoundError if the sale does not exist
   * @throws InvalidSaleTransitionError if the sale is not pending
   */
  markCompleted(saleId: string, payments: readonly SalePayment[]): CompletedSale {
    return this.#store.transaction(() => {
      const { status } = this.#requireState(saleId);
      assertSaleTransition(saleId, status, 'completed');
      const completedAt = new Date().toISOString();
      const paymentIds = payments.map(() => uuidV7());
      // Each card gets its local folio as it is written, so the next one reads it as the highest (E1-83).
      const written = payments.map((payment, index): SalePayment => {
        const localFolio = payment.method === 'card_manual' ? this.#cardFolios.peek() : null;
        this.#insertPayment.run(paymentIds[index]!, this.#tenantId, saleId, payment.method, payment.amountCents, payment.reference, localFolio, completedAt);
        return localFolio === null ? payment : { ...payment, localFolio };
      });
      // The folio is taken inside the transaction that completes the sale, so two sales never get the same one.
      const { next: folio } = this.#nextFolio.get(this.#tenantId) as unknown as { next: number };
      this.#complete.run(completedAt, folio, this.#tenantId, saleId);
      // The sale takes its products out of the stock in the same transaction, so one never exists without the other.
      const lines = this.#stockLines.all(this.#tenantId, saleId) as unknown as { id: string; product_id: string; quantity_milli: number }[];
      const { business_day: businessDay } = this.#sessionOf.get(this.#tenantId, saleId) as unknown as { business_day: string | null };
      const ingredients = this.#ingredientsOf.all(this.#tenantId, saleId) as unknown as IngredientRow[];
      postWith(this.#insertStock, this.#tenantId, [
        ...lines.map((line) => ({
          productId: line.product_id,
          type: 'sale' as const,
          quantityMilli: -line.quantity_milli,
          source: 'sale_line',
          sourceId: line.id,
          ...(businessDay === null ? {} : { businessDay }),
        })),
        ...ingredients.map((ingredient) => ({
          productId: ingredient.product_id,
          type: 'sale' as const,
          quantityMilli: -ingredient.quantity_milli,
          source: 'sale_line_ingredient',
          sourceId: ingredient.sale_line_id,
          ...(businessDay === null ? {} : { businessDay }),
        })),
      ]);
      // A lot or a serial leaves with its line, FEFO unless the cashier chose the lot (F4-16, F4-17, ADR 0148).
      const traces = this.#trace.completeSaleWithinTransaction(saleId, completedAt);
      // The core hears about the sale in the same transaction, so a completed sale is never left out of the outbox.
      this.#queueCompletedSale(saleId, folio, completedAt, written, paymentIds, traces);
      this.#completionListener?.(saleId, written, completedAt);
      return { folio, completedAt, businessDay, payments: written };
    });
  }

  #queueCompletedSale(
    saleId: string,
    folio: number,
    completedAt: string,
    payments: readonly SalePayment[],
    paymentIds: readonly string[],
    traces: ReadonlyMap<string, LineTrace>,
  ): void {
    const sale = this.#findTotals.get(this.#tenantId, saleId) as unknown as SaleRow;
    const origin = this.#sessionOf.get(this.#tenantId, saleId) as unknown as {
      cash_session_id: string | null;
      cashier_id: string | null;
      business_day: string | null;
      customer_id: string | null;
    };
    const lines = this.#readLines(saleId);
    const ageCheck = this.#trace.ageCheckOf(saleId);
    const coupon = this.#couponOf.get(this.#tenantId, saleId) as unknown as SaleCouponRow | undefined;
    const prescriptions = this.#prescriptionsByLine(saleId);
    const dining = this.#diningOf.get(this.#tenantId, saleId) as unknown as SaleDiningRow | undefined;
    this.#outbox.enqueue(
      'sale.completed',
      {
        saleId,
        folio,
        cashSessionId: origin.cash_session_id,
        cashierId: origin.cashier_id,
        completedAt,
        // Only a backdated capture sends the day it belongs to; without it the core takes the local day of completedAt.
        ...(origin.business_day === null ? {} : { businessDate: origin.business_day }),
        ...(origin.customer_id === null ? {} : { customerId: origin.customer_id }),
        subtotalCents: sale.subtotal_cents,
        taxCents: sale.tax_cents,
        totalCents: sale.total_cents,
        lines: lines.map((line, index) => ({
          id: line.id,
          lineNumber: index + 1,
          productId: line.productId,
          productName: line.productName,
          unit: line.quantity.unit,
          quantityMilli: line.quantity.milli,
          unitPriceE4: line.unitPriceE4,
          taxFactor: line.totals.taxRate.factor,
          taxRateBp: line.totals.taxRate.rateBp,
          subtotalCents: line.totals.subtotalCents,
          taxCents: line.totals.taxCents,
          lineTotalCents: line.totals.totalCents,
          // Optional in the contract: only a line promotions could touch carries it, so the core revalidates just those
          // and a core that predates F3-14 is never sent it by an older register (ADR 0144).
          ...(line.promotion === undefined
            ? {}
            : {
                promotion: {
                  baseAmountCents: line.promotion.baseAmountCents,
                  discounts: line.promotion.promotions.map(({ ruleId, ruleRevision, ruleName, discountCents }) => ({ ruleId, ruleRevision, ruleName, discountCents })),
                },
              }),
          // Only a line of a controlled product carries its lots or serials, so a plain sale reads as before (ADR 0148).
          ...wireLineTrace(traces.get(line.id)),
          // Only a line with a recipe or options carries them, so a plain sale reads as before (ADR 0152).
          ...(line.madeToOrder === true ? { madeToOrder: true } : {}),
          ...(line.modifiers === undefined
            ? {}
            : { modifiers: line.modifiers.map(({ optionId, groupName, optionName, priceCents }) => ({ optionId, groupName, optionName, priceCents })) }),
          ...(line.ingredients === undefined
            ? {}
            : { ingredients: line.ingredients.map(({ productId, unit, quantityMilli }) => ({ productId, unit, quantityMilli })) }),
          // Only a line of a product that asks for the prescription carries it, so a plain sale reads as before (ADR 0157).
          ...(prescriptions.has(line.id) ? { prescription: prescriptions.get(line.id) } : {}),
        })),
        ...(ageCheck === null ? {} : { ageCheck }),
        // Only a sale with a coupon carries it, so a core that predates F3-15 never sees the field (ADR 0153).
        ...(coupon === undefined
          ? {}
          : {
              coupon: {
                redemptionId: coupon.redemption_id,
                couponId: coupon.coupon_id,
                code: coupon.code,
                couponRevision: coupon.coupon_revision,
                offline: coupon.offline === 1,
              },
            }),
        // Only a sale that charges a table carries it, so a core that predates F4-19 never sees the field (ADR 0157).
        ...(dining === undefined
          ? {}
          : { dining: { orderId: dining.order_id, tableId: dining.table_id, tableName: dining.table_name, covers: dining.covers } }),
        payments: payments.map((payment, index) => ({
          id: paymentIds[index],
          method: payment.method,
          amountCents: payment.amountCents,
          reference: payment.reference,
          // Optional in the contract, so a core that predates it is never sent the field it would not know (E1-83).
          ...(payment.localFolio === undefined || payment.localFolio === null ? {} : { localFolio: payment.localFolio }),
        })),
      },
      completedAt,
    );
  }

  /**
   * Marks a pending sale as `cancelled`. It stays in the database, because a sale is never deleted.
   *
   * @param saleId the sale that was not paid
   * @throws SaleNotFoundError if the sale does not exist
   * @throws InvalidSaleTransitionError if the sale is not pending
   */
  cancel(saleId: string): void {
    this.#store.transaction(() => {
      assertSaleTransition(saleId, this.#requireState(saleId).status, 'cancelled');
      this.#resolve.run('cancelled', new Date().toISOString(), this.#tenantId, saleId);
    });
  }

  /**
   * Reads the sales waiting to be resolved.
   *
   * @returns the pending sales of this business, oldest first
   */
  listPending(): PendingSale[] {
    const rows = this.#listPending.all(this.#tenantId) as unknown as PendingSaleRow[];
    return rows.map((row) => this.#toPendingSale(row));
  }

  /**
   * Reads the last completed sale of this business with its payments, which is what a reprint needs.
   *
   * @returns the sale with its folio and time, or null if no sale was completed yet
   */
  findLastCompletedSale(): CompletedSaleRecord | null {
    const row = this.#findLastCompleted.get(this.#tenantId) as unknown as CompletedRow | undefined;
    return row === undefined ? null : this.#toCompletedRecord(row);
  }

  /**
   * Reads one completed sale with its payments, so its ticket can be printed later.
   *
   * @param saleId the sale
   * @returns the sale with its folio and time, or null if it does not exist, is not completed, or belongs to another business
   */
  findCompletedSale(saleId: string): CompletedSaleRecord | null {
    const row = this.#findCompleted.get(this.#tenantId, saleId) as unknown as CompletedRow | undefined;
    return row === undefined ? null : this.#toCompletedRecord(row);
  }

  #toCompletedRecord(row: CompletedRow): CompletedSaleRecord {
    const payments = this.#paymentsOf.all(this.#tenantId, row.id) as unknown as PaymentRow[];
    return {
      folio: row.folio,
      completedAt: row.resolved_at,
      businessDay: row.business_day,
      sale: this.#toSaleToSave(row),
      payments: payments.map(({ method, amount_cents: amountCents, reference, local_folio: localFolio }) => ({
        method,
        amountCents,
        reference,
        ...(localFolio === null ? {} : { localFolio }),
      })),
    };
  }
  /**
   * Reads a pending sale back exactly as it was saved, with its lines, so it can be charged and ticketed.
   *
   * @param saleId the sale
   * @returns the sale, or null if it does not exist, is not pending, or belongs to another business
   */
  findPendingSale(saleId: string): SaleToSave | null {
    const row = this.#findPendingSale.get(this.#tenantId, saleId) as unknown as SaleRow | undefined;
    return row === undefined ? null : this.#toSaleToSave(row);
  }

  /** The lines of a sale with their promotions, as they were saved. */
  #readLines(saleId: string): SaleLineToSave[] {
    const rows = this.#fullLinesOf.all(this.#tenantId, saleId) as unknown as SavedLineRow[];
    const promotions = new Map<string, AppliedPromotion[]>();
    for (const row of this.#promotionsOf.all(this.#tenantId, saleId) as unknown as PromotionRow[]) {
      const list = promotions.get(row.sale_line_id) ?? [];
      list.push({ ruleId: row.rule_id, ruleRevision: row.rule_revision, ruleName: row.rule_name, discountCents: row.discount_cents });
      promotions.set(row.sale_line_id, list);
    }
    const modifiers = this.#modifiersByLine(saleId);
    const ingredients = new Map<string, LineIngredient[]>();
    for (const row of this.#ingredientsOf.all(this.#tenantId, saleId) as unknown as IngredientRow[]) {
      const list = ingredients.get(row.sale_line_id) ?? [];
      list.push({ productId: row.product_id, unit: row.unit, quantityMilli: row.quantity_milli });
      ingredients.set(row.sale_line_id, list);
    }
    return rows.map((row) => ({
      ...toSaleLine(row, promotions.get(row.id) ?? []),
      ...(row.made_to_order === 1 ? { madeToOrder: true as const } : {}),
      ...withList('modifiers', modifiers.get(row.id)),
      ...withList('ingredients', ingredients.get(row.id)),
    }));
  }

  /** The options of each line of a sale, as they were saved (F4-14). */
  #modifiersByLine(saleId: string): Map<string, SaleModifier[]> {
    const byLine = new Map<string, SaleModifier[]>();
    for (const row of this.#modifiersOf.all(this.#tenantId, saleId) as unknown as ModifierRow[]) {
      const list = byLine.get(row.sale_line_id) ?? [];
      list.push({ optionId: row.option_id, groupName: row.group_name, optionName: row.option_name, priceCents: row.price_cents });
      byLine.set(row.sale_line_id, list);
    }
    return byLine;
  }

  #toSaleToSave(row: SaleRow): SaleToSave {
    return {
      saleId: row.id,
      idempotencyKey: row.idempotency_key,
      lines: this.#readLines(row.id),
      subtotalCents: row.subtotal_cents,
      taxCents: row.tax_cents,
      totalCents: row.total_cents,
    };
  }

  /**
   * Tells whether a completed sale already used a coupon (F3-15), so the same use never goes in two sales.
   *
   * @param redemptionId the UUIDv7 of the use
   * @returns `true` when a completed sale carries it
   */
  isCouponUsed(redemptionId: string): boolean {
    return this.#completedWithCoupon.get(this.#tenantId, redemptionId) !== undefined;
  }

  /**
   * Finds the pending sale created with this key.
   *
   * @param idempotencyKey the key sent when the sale was saved
   * @returns the sale, or null if there is no pending sale with that key
   */
  findPendingByIdempotencyKey(idempotencyKey: string): PendingSale | null {
    const row = this.#findPendingByKey.get(this.#tenantId, idempotencyKey) as unknown as PendingSaleRow | undefined;
    return row === undefined ? null : this.#toPendingSale(row);
  }

  #insert(sale: SaleToSave): void {
    const { saleId, idempotencyKey, subtotalCents, taxCents, totalCents } = sale;
    const occurredAt = new Date();
    const session = sale.cashSessionId === undefined ? undefined : (this.#sessionDay.get(this.#tenantId, sale.cashSessionId) as unknown as SessionDaySql | undefined);
    const businessDay = session === undefined ? null : businessDayOf(session, occurredAt.getTime());
    this.#insertSale.run(
      saleId,
      this.#tenantId,
      idempotencyKey,
      subtotalCents,
      taxCents,
      totalCents,
      occurredAt.toISOString(),
      sale.cashSessionId ?? null,
      sale.cashierId ?? null,
      businessDay,
      businessDay === null ? null : new Date(momentOnDay(occurredAt.getTime(), businessDay)).toISOString(),
      sale.customerId ?? null,
    );
    sale.lines.forEach((line, index) => {
      this.#insertSaleLine(saleId, line, index + 1);
      if (line.choice !== undefined) {
        this.#trace.saveChoiceWithinTransaction(saleId, line.id, line.productId, line.choice);
      }
    });
    if (sale.ageConfirmedBy !== undefined) {
      this.#trace.confirmAgeWithinTransaction(saleId, sale.ageConfirmedBy);
    }
    if (sale.coupon !== undefined) {
      const { redemptionId, couponId, code, couponRevision, offline } = sale.coupon;
      this.#insertCoupon.run(saleId, this.#tenantId, redemptionId, couponId, code, couponRevision, offline ? 1 : 0);
    }
    for (const line of sale.lines) {
      if (line.prescription !== undefined) {
        const { doctorName, doctorLicense, issuedOn, folio, retained } = line.prescription;
        this.#insertPrescription.run(line.id, this.#tenantId, saleId, doctorName, doctorLicense, issuedOn, folio ?? null, retained ? 1 : 0);
      }
    }
    if (sale.dining !== undefined) {
      const { orderId, tableId, tableName, covers, lineIds } = sale.dining;
      this.#insertDining.run(saleId, this.#tenantId, orderId, tableId, tableName, covers);
      for (const lineId of lineIds) {
        this.#insertDiningLine.run(saleId, lineId);
      }
    }
  }

  /** The prescriptions of the lines of a sale, as the contract sends them (F4-21). */
  #prescriptionsByLine(saleId: string): Map<string, SalePrescription> {
    const rows = this.#prescriptionsOf.all(this.#tenantId, saleId) as unknown as SalePrescriptionRow[];
    return new Map(
      rows.map((row) => [
        row.sale_line_id,
        {
          doctorName: row.doctor_name,
          doctorLicense: row.doctor_license,
          issuedOn: row.issued_on,
          ...(row.folio === null ? {} : { folio: row.folio }),
          retained: row.retained === 1,
        },
      ]),
    );
  }

  #insertSaleLine(saleId: string, line: SaleLineToSave, lineNumber: number): void {
    const { subtotalCents, taxCents, totalCents, taxRate } = line.totals;
    this.#insertLine.run(
      line.id,
      this.#tenantId,
      saleId,
      lineNumber,
      line.productId,
      line.productName,
      line.quantity.unit,
      line.quantity.milli,
      line.unitPriceE4,
      taxRate.factor,
      taxRate.rateBp,
      subtotalCents,
      taxCents,
      totalCents,
      line.packaging?.name ?? null,
      line.packaging?.unitsMilli ?? null,
      line.promotion?.baseAmountCents ?? null,
      line.madeToOrder === true ? 1 : 0,
    );
    line.modifiers?.forEach((modifier, index) =>
      this.#insertModifier.run(line.id, index + 1, this.#tenantId, saleId, modifier.optionId, modifier.groupName, modifier.optionName, modifier.priceCents),
    );
    line.ingredients?.forEach((ingredient, index) =>
      this.#insertIngredient.run(line.id, ingredient.productId, this.#tenantId, saleId, index + 1, ingredient.unit, ingredient.quantityMilli),
    );
    line.promotion?.promotions.forEach((promotion, index) =>
      this.#insertPromotion.run(line.id, index + 1, this.#tenantId, saleId, promotion.ruleId, promotion.ruleRevision, promotion.ruleName, promotion.discountCents),
    );
  }

  #requireState(saleId: string): SaleStateRow {
    const row = this.#findState.get(this.#tenantId, saleId) as unknown as SaleStateRow | undefined;
    if (row === undefined) {
      throw new SaleNotFoundError(saleId);
    }
    return row;
  }

  #toPendingSale({ id, occurred_at: occurredAt, total_cents: totalCents }: PendingSaleRow): PendingSale {
    const lines = this.#linesOf.all(this.#tenantId, id) as unknown as PendingLineRow[];
    const modifiers = this.#modifiersByLine(id);
    return { id, occurredAt, totalCents, lines: lines.map((line) => ({ ...toPendingSaleLine(line), ...withList('modifiers', modifiers.get(line.id)) })) };
  }
}

/** Saving a sale again is only for trying another payment method, which makes no sense once it is resolved. */
function assertStillPending(saleId: string, status: SaleStatus): void {
  if (status === 'completed') {
    throw new SaleAlreadyCompletedError(saleId);
  }
  if (status !== 'pending_payment') {
    throw new InvalidSaleTransitionError(saleId, status, 'pending_payment');
  }
}

function toSaleLine(row: SavedLineRow, promotions: readonly AppliedPromotion[]): SaleLineToSave {
  return {
    id: row.id,
    productId: row.product_id,
    productName: row.product_name,
    quantity: { milli: row.quantity_milli, unit: row.unit },
    unitPriceE4: row.unit_price_e4,
    totals: {
      subtotalCents: row.subtotal_cents,
      taxCents: row.tax_cents,
      totalCents: row.line_total_cents,
      taxRate: taxRateOf(row.tax_factor, row.tax_rate_bp),
    },
    ...packagingOf(row),
    ...(row.promotion_base_cents === null ? {} : { promotion: { baseAmountCents: row.promotion_base_cents, promotions } }),
  };
}

/** An optional list field: absent when the line has none, so a plain line reads as it always did. */
function withList<K extends string, T>(key: K, list: readonly T[] | undefined): { [P in K]?: readonly T[] } {
  return (list === undefined || list.length === 0 ? {} : { [key]: list }) as { [P in K]?: readonly T[] };
}

/** The package a line was sold in, as an optional field, so a line of the base unit reads as it always did (E1-71). */
function packagingOf(row: { readonly packaging_name: string | null; readonly packaging_units_milli: number | null }): { packaging?: { name: string; unitsMilli: number } } {
  return row.packaging_name === null || row.packaging_units_milli === null ? {} : { packaging: { name: row.packaging_name, unitsMilli: row.packaging_units_milli } };
}
function toPendingSaleLine(row: PendingLineRow): PendingSaleLine {
  return {
    productName: row.product_name,
    quantity: { milli: row.quantity_milli, unit: row.unit },
    unitPriceE4: row.unit_price_e4,
    totalCents: row.line_total_cents,
    ...packagingOf(row),
  };
}

interface SessionDaySql {
  readonly business_day: string | null;
  readonly session_day: string | null;
}

/**
 * The day a sale counts on: the day of its session. A backdated capture puts it on its day (E1-60), and so does a session
 * of a past day that was resumed because it was left without its cut (E1-61). A sale rung up on the day its session opened
 * has no business day, so it reads as every sale did before.
 *
 * @param session the day the session captures and the day it belongs to
 * @param occurredAtMs when the sale was rung up
 * @returns the past day, or null when the sale counts on the day it happened
 */
function businessDayOf(session: SessionDaySql, occurredAtMs: number): string | null {
  if (session.business_day !== null) {
    return session.business_day;
  }
  return session.session_day !== null && session.session_day !== localDayOf(occurredAtMs) ? session.session_day : null;
}

/** The lots or serials of a line as the contract carries them, or nothing for a plain line. */
function wireLineTrace(trace: LineTrace | undefined): ReturnType<typeof wireTrace> {
  if (trace === undefined) {
    return {};
  }
  return wireTrace(trace, trace.lots.length > 0 ? 'lot' : 'serial');
}

/** The coupon of a sale as `sale_coupon` keeps it (F3-15). */
interface SalePrescriptionRow {
  sale_line_id: string;
  doctor_name: string;
  doctor_license: string;
  issued_on: string;
  folio: string | null;
  retained: number;
}

interface SaleDiningRow {
  order_id: string;
  table_id: string;
  table_name: string;
  covers: number;
}

interface SaleCouponRow {
  redemption_id: string;
  coupon_id: string;
  code: string;
  coupon_revision: number;
  offline: number;
}
