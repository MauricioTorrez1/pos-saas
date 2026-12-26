import type { StatementSync } from 'node:sqlite';

import type { Unit } from '@pos-saas/money';

import { returnedIngredientsOf, type LineIngredient } from '../../shared/composition';
import type { RefundShare } from '../../shared/returns';
import type { LocalStore } from '../local-store/local-store';
import { INSERT_STOCK_MOVEMENT_SQL, postWith } from '../inventory/stock-store';
import { SyncOutbox } from '../sync/sync-outbox';
import { TraceabilityBook, wireTrace } from '../traceability/traceability-book';
import { uuidV7 } from '../uuid-v7';

/** A completed sale, as the database has it. */
export interface CompletedSaleRow {
  readonly id: string;
  readonly folio: number;
  readonly completedAt: string;
  readonly totalCents: number;
}

/** A line of a sale with what already came back. */
export interface ReturnLineRow {
  readonly id: string;
  readonly productName: string;
  readonly unit: Unit;
  readonly soldMilli: number;
  readonly unitPriceE4: number;
  readonly lineTotalCents: number;
  readonly returnedMilli: number;
  readonly refundedCents: number;
}

/** What the customer paid with, and what was already given back by that means. */
export interface PaymentRefundRow {
  readonly method: 'cash' | 'transfer' | 'card' | 'card_manual' | 'account' | 'points';
  readonly reference: string | null;
  readonly paidCents: number;
  readonly refundedCents: number;
}

/** Everything saved when something comes back. */
export interface ReturnRecord {
  readonly saleId: string;
  readonly cashSessionId: string;
  readonly requestedBy: string;
  readonly authorizedBy: string;
  readonly reason: string;
  readonly totalCents: number;
  /** `serialNumbers` names the serials that come back of a serialized line; without them the first ones sold come back. */
  readonly lines: readonly { readonly saleLineId: string; readonly quantityMilli: number; readonly refundCents: number; readonly serialNumbers?: readonly string[] }[];
  readonly refunds: readonly RefundShare[];
}

interface SaleRowSql {
  readonly id: string;
  readonly folio: number;
  readonly resolved_at: string;
  readonly total_cents: number;
}

interface LineRowSql {
  readonly id: string;
  readonly product_name: string;
  readonly unit: Unit;
  readonly quantity_milli: number;
  readonly unit_price_e4: number;
  readonly line_total_cents: number;
  readonly returned_milli: number;
  readonly refunded_cents: number;
}

interface PaymentRowSql {
  readonly method: PaymentRefundRow['method'];
  readonly reference: string | null;
  readonly paid_cents: number;
  readonly refunded_cents: number;
}

/** Keeps the returns of one business. A return is a record next to the sale, and the sale itself never changes. */
export class ReturnStore {
  readonly #store: LocalStore;
  readonly #tenantId: string;
  readonly #findByFolio: StatementSync;
  readonly #findById: StatementSync;
  readonly #lines: StatementSync;
  readonly #payments: StatementSync;
  readonly #insertReturn: StatementSync;
  readonly #insertLine: StatementSync;
  readonly #insertRefund: StatementSync;
  readonly #insertStock: StatementSync;
  readonly #productOfLine: StatementSync;
  readonly #ingredientsOfLine: StatementSync;
  readonly #returnedOfLine: StatementSync;
  readonly #outbox: SyncOutbox;
  readonly #trace: TraceabilityBook;
  #returnListener: ((returnId: string, saleId: string, occurredAt: string) => void) | null = null;

  /**
   * @param store the open local database
   * @param tenantId the business whose returns this store sees
   */
  /**
   * Names who writes what a return does outside the return itself, such as the points of the club (F2-06). It runs inside
   * the transaction that saves the return, after its lines and refunds are written.
   *
   * @param listener what to run, or null to stop
   */
  onRegistered(listener: ((returnId: string, saleId: string, occurredAt: string) => void) | null): void {
    this.#returnListener = listener;
  }

  constructor(store: LocalStore, tenantId: string) {
    this.#store = store;
    this.#tenantId = tenantId;
    this.#outbox = new SyncOutbox(store, tenantId);
    this.#trace = new TraceabilityBook(store, tenantId);
    this.#findByFolio = store.prepare(`
      SELECT id, folio, resolved_at, total_cents FROM sale WHERE tenant_id = ? AND folio = ? AND status = 'completed'
    `);
    this.#findById = store.prepare(`
      SELECT id, folio, resolved_at, total_cents FROM sale WHERE tenant_id = ? AND id = ? AND status = 'completed'
    `);
    this.#lines = store.prepare(`
      SELECT l.id, l.product_name, l.unit, l.quantity_milli, l.unit_price_e4, l.line_total_cents,
        coalesce((SELECT sum(rl.quantity_milli) FROM sale_return_line rl WHERE rl.sale_line_id = l.id), 0) AS returned_milli,
        coalesce((SELECT sum(rl.refund_cents) FROM sale_return_line rl WHERE rl.sale_line_id = l.id), 0) AS refunded_cents
      FROM sale_line l WHERE l.tenant_id = ? AND l.sale_id = ? ORDER BY l.line_number
    `);
    // The part of a layaway pickup was collected in the drawer over time, so it goes back in cash; a part on credit goes
    // back to the account through a trigger (ADR 0097).
    this.#payments = store.prepare(`
      SELECT CASE p.method WHEN 'layaway' THEN 'cash' ELSE p.method END AS method, p.reference, p.amount_cents AS paid_cents,
        coalesce((
          SELECT sum(rp.amount_cents) FROM refund_payment rp JOIN sale_return r ON r.id = rp.return_id
          WHERE r.sale_id = p.sale_id AND rp.method = (CASE p.method WHEN 'layaway' THEN 'cash' ELSE p.method END)
            AND rp.reference IS p.reference
        ), 0) AS refunded_cents
      FROM payment p WHERE p.tenant_id = ? AND p.sale_id = ? ORDER BY p.rowid
    `);
    this.#insertReturn = store.prepare(`
      INSERT INTO sale_return (id, tenant_id, sale_id, cash_session_id, requested_by, authorized_by, reason, total_cents, occurred_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    this.#insertLine = store.prepare(`
      INSERT INTO sale_return_line (id, tenant_id, return_id, sale_line_id, quantity_milli, refund_cents) VALUES (?, ?, ?, ?, ?, ?)
    `);
    this.#insertStock = store.prepare(INSERT_STOCK_MOVEMENT_SQL);
    this.#productOfLine = store.prepare('SELECT product_id, quantity_milli, made_to_order FROM sale_line WHERE tenant_id = ? AND id = ?');
    this.#ingredientsOfLine = store.prepare(`
      SELECT product_id, unit, quantity_milli FROM sale_line_ingredient WHERE tenant_id = ? AND sale_line_id = ? ORDER BY position
    `);
    this.#returnedOfLine = store.prepare(`
      SELECT coalesce(sum(quantity_milli), 0) AS returned_milli FROM sale_return_line WHERE tenant_id = ? AND sale_line_id = ?
    `);
    this.#insertRefund = store.prepare(`
      INSERT INTO refund_payment (id, tenant_id, return_id, method, amount_cents, reference) VALUES (?, ?, ?, ?, ?, ?)
    `);
  }

  /**
   * Works out what a return of part of a line gives back of each ingredient the line took, counted on everything that
   * came back of the line, so partial returns never give back more than it took. Read before the return line is written.
   */
  #returnedIngredients(saleLineId: string, returningMilli: number): LineIngredient[] {
    const taken = (this.#ingredientsOfLine.all(this.#tenantId, saleLineId) as unknown as { product_id: string; unit: Unit; quantity_milli: number }[]).map(
      (row) => ({ productId: row.product_id, unit: row.unit, quantityMilli: row.quantity_milli }),
    );
    if (taken.length === 0) {
      return [];
    }
    const { quantity_milli: soldMilli } = this.#productOfLine.get(this.#tenantId, saleLineId) as unknown as { quantity_milli: number };
    const { returned_milli: returnedMilli } = this.#returnedOfLine.get(this.#tenantId, saleLineId) as unknown as { returned_milli: number };
    return returnedIngredientsOf(taken, soldMilli, returnedMilli, returningMilli);
  }

  /**
   * Finds a completed sale by the number of its folio.
   *
   * @param folio the number of the folio
   * @returns the sale, or null if there is no completed sale with it
   */
  findCompletedByFolio(folio: number): CompletedSaleRow | null {
    const row = this.#findByFolio.get(this.#tenantId, folio) as unknown as SaleRowSql | undefined;
    return row === undefined ? null : { id: row.id, folio: row.folio, completedAt: row.resolved_at, totalCents: row.total_cents };
  }

  /**
   * Finds a completed sale by its id.
   *
   * @param saleId the sale
   * @returns the sale, or null if it does not exist or is not completed
   */
  findCompletedById(saleId: string): CompletedSaleRow | null {
    const row = this.#findById.get(this.#tenantId, saleId) as unknown as SaleRowSql | undefined;
    return row === undefined ? null : { id: row.id, folio: row.folio, completedAt: row.resolved_at, totalCents: row.total_cents };
  }

  /**
   * Reads the lines of a sale with what came back from each.
   *
   * @param saleId the sale
   * @returns its lines in order
   */
  lines(saleId: string): ReturnLineRow[] {
    return (this.#lines.all(this.#tenantId, saleId) as unknown as LineRowSql[]).map((row) => ({
      id: row.id,
      productName: row.product_name,
      unit: row.unit,
      soldMilli: row.quantity_milli,
      unitPriceE4: row.unit_price_e4,
      lineTotalCents: row.line_total_cents,
      returnedMilli: row.returned_milli,
      refundedCents: row.refunded_cents,
    }));
  }

  /**
   * Reads what the customer paid with and what was already given back by each means.
   *
   * @param saleId the sale
   * @returns its payments in the order they were recorded
   */
  payments(saleId: string): PaymentRefundRow[] {
    return (this.#payments.all(this.#tenantId, saleId) as unknown as PaymentRowSql[]).map((row) => ({
      method: row.method,
      reference: row.reference,
      paidCents: row.paid_cents,
      refundedCents: row.refunded_cents,
    }));
  }

  /**
   * Saves a return, its lines, and what is given back, all in one transaction.
   *
   * @param record the return
   * @returns the id of the return
   */
  insert(record: ReturnRecord): string {
    const id = uuidV7();
    const occurredAt = new Date().toISOString();
    this.#store.transaction(() => {
      this.#insertReturn.run(
        id,
        this.#tenantId,
        record.saleId,
        record.cashSessionId,
        record.requestedBy,
        record.authorizedBy,
        record.reason,
        record.totalCents,
        occurredAt,
      );
      const queuedLines: Record<string, unknown>[] = [];
      for (const line of record.lines) {
        const lineId = uuidV7();
        const ingredients = this.#returnedIngredients(line.saleLineId, line.quantityMilli);
        this.#insertLine.run(lineId, this.#tenantId, id, line.saleLineId, line.quantityMilli, line.refundCents);
        // What comes back goes back on the shelf, in the same transaction as the return. A product made to order gives
        // back its share of the ingredients instead of itself (F4-13, ADR 0152).
        const sold = this.#productOfLine.get(this.#tenantId, line.saleLineId) as unknown as { product_id: string; made_to_order: number };
        const productId = sold.product_id;
        postWith(this.#insertStock, this.#tenantId, [
          ...(sold.made_to_order === 1 ? [] : [{ productId, type: 'return' as const, quantityMilli: line.quantityMilli, source: 'return_line', sourceId: lineId }]),
          ...ingredients.map((ingredient) => ({
            productId: ingredient.productId,
            type: 'return' as const,
            quantityMilli: ingredient.quantityMilli,
            source: 'return_line_ingredient',
            sourceId: lineId,
          })),
        ]);
        // A lot or a serial goes back to where the sale took it from (F4-16, F4-17, ADR 0148); a plain product sends nothing more.
        const trace = this.#trace.returnLineWithinTransaction(line.saleLineId, lineId, productId, line.quantityMilli, occurredAt, line.serialNumbers);
        queuedLines.push({
          id: lineId,
          saleLineId: line.saleLineId,
          quantityMilli: line.quantityMilli,
          refundCents: line.refundCents,
          ...wireTrace(trace, this.#trace.flagsOf(productId).tracking),
          ...(ingredients.length === 0 ? {} : { ingredients }),
        });
      }
      const queuedRefunds: { id: string; method: string; amountCents: number; reference: string | null }[] = [];
      for (const refund of record.refunds) {
        const refundId = uuidV7();
        queuedRefunds.push({ id: refundId, method: refund.method, amountCents: refund.amountCents, reference: refund.reference });
        this.#insertRefund.run(refundId, this.#tenantId, id, refund.method, refund.amountCents, refund.reference);
      }
      // The core hears about the return in the same transaction, so a refund is never left out of the outbox.
      this.#outbox.enqueue('return.registered', {
        returnId: id,
        saleId: record.saleId,
        cashSessionId: record.cashSessionId,
        requestedBy: record.requestedBy,
        authorizedBy: record.authorizedBy,
        reason: record.reason,
        totalCents: record.totalCents,
        lines: queuedLines,
        refunds: queuedRefunds,
      });
      this.#returnListener?.(id, record.saleId, occurredAt);
    });
    return id;
  }
}
