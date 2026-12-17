import type { StatementSync } from 'node:sqlite';

import { DENOMINATIONS_CENTS, type ExpectedCut } from '../../shared/cash';
import { isWithinRevisionWindow, type CutRevisionKind } from '../../shared/cut-revision';
import type { CountAndAmount, CutReport, CutReportRevision, CutSummary, DenominationLine } from '../../shared/cut-ticket';
import { MISC_PRODUCT_ID } from '../../shared/miscellaneous';
import { PROVISIONAL_REGISTER_CODE } from '../checkout/ticket/ticket';
import type { LocalStore } from '../local-store/local-store';
import { divideHalfUp } from '../reports/average-cost';
import { cancelledSaleSql } from '../reports/cancelled-sale-sql';
import type { DashboardService } from '../reports/dashboard-service';
import { localDayOf } from '../reports/period';

/** How many products the ticket lists under «Más vendidos». */
export const CUT_TOP_PRODUCTS = 5;
/** How many past cuts the list shows. */
export const CUT_LIST_LIMIT = 30;
const FOLIO_DIGITS = 6;
/** A unit price in ten-thousandths of a peso times thousandths of a unit gives cents after dividing by this. */
const E4_MILLI_PER_CENT = 100_000n;

interface CutRowSql {
  readonly id: string;
  readonly session_id: string;
  readonly cut_at: string;
  readonly cut_by_name: string;
  readonly expected_cash_cents: number;
  readonly counted_cash_cents: number;
  readonly expected_card_cents: number;
  readonly counted_card_cents: number;
  readonly expected_transfer_cents: number;
  readonly counted_transfer_cents: number;
  readonly denominations: string;
  readonly reason: string | null;
  readonly opened_at: string;
  readonly opening_float_cents: number;
  readonly opened_by_name: string;
  readonly business_day: string | null;
  readonly session_day: string | null;
  readonly amends_cut_id: string | null;
  readonly number: number;
  readonly revision_kind: CutRevisionKind | null;
  readonly revised_at: string | null;
  readonly revised_by_name: string | null;
  readonly revision_reason: string | null;
  readonly original_cash_cents: number;
  readonly original_card_cents: number;
  readonly original_transfer_cents: number;
}

interface MethodRowSql {
  readonly method: string;
  readonly amount: number;
}

const CUT_SQL = `
  SELECT c.id, c.session_id, c.cut_at, cu.name AS cut_by_name, c.expected_cash_cents, c.counted_cash_cents, c.expected_card_cents,
         c.counted_card_cents, c.expected_transfer_cents, c.counted_transfer_cents, c.denominations, c.reason,
         s.opened_at, s.opening_float_cents, ou.name AS opened_by_name, s.business_day, s.session_day, s.amends_cut_id,
         (SELECT count(*) FROM cash_cut c2 WHERE c2.tenant_id = c.tenant_id AND (c2.cut_at < c.cut_at OR (c2.cut_at = c.cut_at AND c2.id <= c.id))) AS number,
         c.revision_kind, c.revised_at, ru.name AS revised_by_name, c.revision_reason,
         o.counted_cash_cents AS original_cash_cents, o.counted_card_cents AS original_card_cents,
         o.counted_transfer_cents AS original_transfer_cents
  FROM cash_cut_current c
  JOIN cash_cut o ON o.id = c.id
  JOIN cash_session s ON s.id = c.session_id
  JOIN app_user cu ON cu.id = c.cut_by
  JOIN app_user ou ON ou.id = s.opened_by
  LEFT JOIN app_user ru ON ru.id = c.revised_by
  WHERE c.tenant_id = ?`;

/**
 * Writes the number of a cut the way the ticket and the list show it.
 *
 * @param number the cut's place among the cuts of the register, from 1
 * @returns text such as `C-000042`
 */
export function formatCutFolio(number: number): string {
  return `C-${String(number).padStart(FOLIO_DIGITS, '0')}`;
}

/**
 * Reads the bills and coins a cut kept.
 *
 * @param json the column as it was saved: counts keyed by the value in cents
 * @returns one line per bill or coin with at least one piece, largest first; empty when nothing usable was kept
 */
export function denominationLines(json: string): DenominationLine[] {
  let saved: unknown;
  try {
    saved = JSON.parse(json);
  } catch {
    return [];
  }
  if (typeof saved !== 'object' || saved === null) {
    return [];
  }
  const counts = saved as Record<string, unknown>;
  return DENOMINATIONS_CENTS.flatMap((valueCents) => {
    const count = counts[String(valueCents)];
    return typeof count === 'number' && Number.isSafeInteger(count) && count > 0 ? [{ valueCents, count, amountCents: valueCents * count }] : [];
  });
}

/**
 * Works out the discount of a line charged at a price that was not the catalog's, from its entry in the audit log.
 *
 * @param detail the detail of a `sale.price_override` entry
 * @returns the product and both prices in ten-thousandths, or null when the entry does not read as one
 */
export function parsePriceOverride(detail: string): { productId: string; catalogPriceE4: number; salePriceE4: number } | null {
  const match = /\(([^()]+)\): catalog (\d+), charged (\d+) ten-thousandths/u.exec(detail);
  if (match === null) {
    return null;
  }
  return { productId: match[1]!, catalogPriceE4: Number(match[2]), salePriceE4: Number(match[3]) };
}

function signedHalfUp(numerator: bigint, denominator: bigint): number {
  const magnitude = Number(divideHalfUp(numerator < 0n ? -numerator : numerator, denominator));
  return numerator < 0n ? -magnitude : magnitude;
}

function sumOf(rows: readonly MethodRowSql[], ...methods: string[]): number {
  return rows.filter((row) => methods.includes(row.method)).reduce((sum, row) => sum + row.amount, 0);
}

function expectedOf(row: CutRowSql, kind: 'expected' | 'counted'): ExpectedCut {
  return kind === 'expected'
    ? { cashCents: row.expected_cash_cents, cardCents: row.expected_card_cents, transferCents: row.expected_transfer_cents }
    : { cashCents: row.counted_cash_cents, cardCents: row.counted_card_cents, transferCents: row.counted_transfer_cents };
}

/** The latest revision of a cut as the ticket notes it, or null when the cut was never revised. */
function revisionOf(row: CutRowSql): CutReportRevision | null {
  if (row.revision_kind === null || row.revised_at === null) {
    return null;
  }
  return {
    kind: row.revision_kind,
    revisedAt: row.revised_at,
    revisedBy: row.revised_by_name ?? '',
    reason: row.revision_reason ?? '',
    originalCounted: { cashCents: row.original_cash_cents, cardCents: row.original_card_cents, transferCents: row.original_transfer_cents },
  };
}

function addCuts(first: ExpectedCut, second: ExpectedCut): ExpectedCut {
  return {
    cashCents: first.cashCents + second.cashCents,
    cardCents: first.cardCents + second.cardCents,
    transferCents: first.transferCents + second.transferCents,
  };
}

/**
 * Gathers everything the ticket of a cash cut prints (E1-69, ADR 0099). The cash comes from the same tables the cut adds
 * up, split by where it came from; the sales come from «Resumen» narrowed to the session, so the ticket, the cut and F11
 * never disagree. It only reads.
 */
export class CutReportReader {
  readonly #store: LocalStore;
  readonly #tenantId: string;
  readonly #figures: Pick<DashboardService, 'sessionFigures'>;
  readonly #findCut: StatementSync;
  readonly #listCuts: StatementSync;
  readonly #now: () => Date;

  /**
   * @param store the open local database
   * @param tenantId the business
   * @param figures the sales of a session as «Resumen» counts them
   * @param now the clock that says whether a cut may still be revised, so a test can move it
   */
  constructor(store: LocalStore, tenantId: string, figures: Pick<DashboardService, 'sessionFigures'>, now: () => Date = () => new Date()) {
    this.#store = store;
    this.#tenantId = tenantId;
    this.#figures = figures;
    this.#now = now;
    this.#findCut = store.prepare(`${CUT_SQL} AND c.id = ?`);
    this.#listCuts = store.prepare(`${CUT_SQL} ORDER BY c.cut_at DESC, c.id DESC LIMIT ?`);
  }

  /** @returns the latest cuts of the register, newest first, each with the count of its latest version */
  list(): CutSummary[] {
    const today = localDayOf(this.#now().getTime());
    return (this.#listCuts.all(this.#tenantId, CUT_LIST_LIMIT) as unknown as CutRowSql[]).map((row) => ({
      cutId: row.id,
      folio: formatCutFolio(row.number),
      cutAt: row.cut_at,
      cutBy: row.cut_by_name,
      businessDay: this.#dayOf(row),
      isSupplementary: row.business_day !== null && row.amends_cut_id !== null,
      cashDifferenceCents: row.counted_cash_cents - row.expected_cash_cents,
      revision: row.revision_kind,
      canRevise: isWithinRevisionWindow(this.#dayOf(row), today),
    }));
  }

  /**
   * Builds the report of a cut.
   *
   * @param cutId the cut
   * @returns everything its ticket prints, or null when there is no such cut
   */
  read(cutId: string): CutReport | null {
    const row = this.#findCut.get(this.#tenantId, cutId) as unknown as CutRowSql | undefined;
    if (row === undefined) {
      return null;
    }
    const sessionId = row.session_id;
    // Just after the cut, so a sale cancelled by then is out and a reprint does not move with later cancellations.
    const asOf = new Date(Date.parse(row.cut_at) + 1).toISOString();
    const figures = this.#figures.sessionFigures(sessionId, CUT_TOP_PRODUCTS, asOf);
    const { totals } = figures;
    const salePayments = this.#methods(
      `SELECT p.method, sum(p.amount_cents) AS amount FROM payment p JOIN sale s ON s.id = p.sale_id
       WHERE s.tenant_id = ? AND s.cash_session_id = ? AND s.status = 'completed' GROUP BY p.method`,
      sessionId,
    );
    // The sales by way of payment, like «Resumen», leave out the sales cancelled whole (ADR 0100); the cash keeps them,
    // because their money came in and went back out as a refund.
    const keptSalePayments = this.#store
      .prepare(
        `SELECT p.method, sum(p.amount_cents) AS amount FROM payment p JOIN sale s ON s.id = p.sale_id
         WHERE s.tenant_id = ? AND s.cash_session_id = ? AND s.status = 'completed' AND NOT ${cancelledSaleSql('s')} GROUP BY p.method`,
      )
      .all(this.#tenantId, sessionId, asOf) as unknown as MethodRowSql[];
    const accountPayments = this.#methods(
      `SELECT method, sum(amount_cents) AS amount FROM account_entry WHERE tenant_id = ? AND cash_session_id = ? AND kind = 'payment' GROUP BY method`,
      sessionId,
    );
    const layawayPayments = this.#methods(
      `SELECT kind || ':' || method AS method, sum(amount_cents) AS amount FROM layaway_payment WHERE tenant_id = ? AND cash_session_id = ? GROUP BY kind, method`,
      sessionId,
    );
    const refunds = this.#methods(
      `SELECT rp.method, sum(rp.amount_cents) AS amount FROM refund_payment rp JOIN sale_return r ON r.id = rp.return_id
       WHERE r.tenant_id = ? AND r.cash_session_id = ? GROUP BY rp.method`,
      sessionId,
    );
    const movements = this.#movements(sessionId);
    const folios = this.#store
      .prepare(
        `SELECT min(folio) AS first, max(folio) AS last, coalesce(max(total_cents), 0) AS largest FROM sale
         WHERE tenant_id = ? AND cash_session_id = ? AND status = 'completed'`,
      )
      .get(this.#tenantId, sessionId) as unknown as { first: number | null; last: number | null; largest: number };
    const original = row.amends_cut_id === null ? undefined : (this.#findCut.get(this.#tenantId, row.amends_cut_id) as unknown as CutRowSql | undefined);
    const expected = expectedOf(row, 'expected');
    const counted = expectedOf(row, 'counted');
    const grossTaxCents = totals.taxCents;
    return {
      cutId: row.id,
      folio: formatCutFolio(row.number),
      registerCode: PROVISIONAL_REGISTER_CODE,
      sessionId,
      openedBy: row.opened_by_name,
      openedAt: row.opened_at,
      cutBy: row.cut_by_name,
      cutAt: row.cut_at,
      businessDay: this.#dayOf(row),
      isSupplementary: original !== undefined,
      denominations: denominationLines(row.denominations),
      cash: {
        openingFloatCents: row.opening_float_cents,
        salesCents: sumOf(salePayments, 'cash'),
        accountPaymentsCents: sumOf(accountPayments, 'cash'),
        layawayPaymentsCents: sumOf(layawayPayments, 'payment:cash'),
        ...movements,
        saleRefundsCents: sumOf(refunds, 'cash'),
        layawayRefundsCents: sumOf(layawayPayments, 'refund:cash'),
      },
      expected,
      counted,
      reason: row.reason,
      amends:
        original === undefined
          ? null
          : {
              cutAt: original.cut_at,
              cutBy: original.cut_by_name,
              combinedExpected: addCuts(expectedOf(original, 'expected'), expected),
              combinedCounted: addCuts(expectedOf(original, 'counted'), counted),
            },
      sales: {
        salesCount: totals.salesCount,
        grossCents: totals.totalCents,
        grossSubtotalCents: totals.subtotalCents,
        grossTaxCents,
        returns: { count: totals.returnsCount, amountCents: totals.returnsCents },
        netCents: totals.netCents,
        netSubtotalCents: totals.netSubtotalCents,
        netTaxCents: totals.netCents - totals.netSubtotalCents,
        byMethod: {
          cashCents: sumOf(keptSalePayments, 'cash'),
          cardCents: sumOf(keptSalePayments, 'card', 'card_manual'),
          transferCents: sumOf(keptSalePayments, 'transfer'),
          creditCents: sumOf(keptSalePayments, 'account'),
          layawayCents: sumOf(keptSalePayments, 'layaway'),
        },
        averageTicketCents: totals.averageTicketCents,
        lineCount: totals.lineCount,
        piecesMilli: figures.piecesMilli,
        firstFolio: folios.first === null ? null : `${PROVISIONAL_REGISTER_CODE}-${String(folios.first).padStart(FOLIO_DIGITS, '0')}`,
        lastFolio: folios.last === null ? null : `${PROVISIONAL_REGISTER_CODE}-${String(folios.last).padStart(FOLIO_DIGITS, '0')}`,
        largestSaleCents: folios.largest,
      },
      exceptions: {
        unpaidCancelled: { count: figures.cancellations.count, amountCents: figures.cancellations.totalCents },
        cancelledSales: this.#cancelledSales(sessionId, row.cut_at),
        droppedSales: this.#droppedSales(row.opened_at, row.cut_at),
        priceOverrides: this.#priceOverrides(sessionId),
        miscLines: this.#miscLines(sessionId),
      },
      credit: {
        soldCents: sumOf(keptSalePayments, 'account'),
        collectedCents: accountPayments.reduce((sum, payment) => sum + payment.amount, 0),
      },
      layaways: {
        paidCents: layawayPayments.filter((payment) => payment.method.startsWith('payment:')).reduce((sum, payment) => sum + payment.amount, 0),
        refundedCents: layawayPayments.filter((payment) => payment.method.startsWith('refund:')).reduce((sum, payment) => sum + payment.amount, 0),
      },
      profit: {
        costOfGoodsCents: totals.costOfGoodsCents ?? 0,
        costOfGoodsWithVatCents: totals.costOfGoodsWithVatCents ?? 0,
        grossProfitCents: totals.grossProfitCents ?? 0,
        grossProfitWithVatCents: totals.grossProfitWithVatCents ?? 0,
        marginBp: totals.marginBp,
        productsWithoutCost: totals.productsWithoutCostSold,
      },
      topProducts: figures.topSellers.map((seller) => ({ name: seller.name, quantityMilli: seller.quantityMilli, unit: seller.unit, amountCents: seller.amountCents })),
      revision: revisionOf(row),
    };
  }

  /** A cut made before E1-61 has no stored day: its day is the one it captured or the local day it opened. */
  #dayOf(row: CutRowSql): string {
    return row.session_day ?? row.business_day ?? localDayOf(Date.parse(row.opened_at));
  }

  #methods(sql: string, sessionId: string): MethodRowSql[] {
    return this.#store.prepare(sql).all(this.#tenantId, sessionId) as unknown as MethodRowSql[];
  }

  /** The cash moved by hand, split into entries, withdrawals, supplier payments and expenses. */
  #movements(sessionId: string): Pick<CutReport['cash'], 'entries' | 'withdrawals' | 'supplierPayments' | 'expenses'> {
    const rows = this.#store
      .prepare(
        `SELECT CASE
                  WHEN m.kind = 'in' THEN 'entries'
                  WHEN EXISTS (SELECT 1 FROM supplier_payment sp WHERE sp.cash_movement_id = m.id) THEN 'supplierPayments'
                  WHEN EXISTS (SELECT 1 FROM expense e WHERE e.cash_movement_id = m.id) THEN 'expenses'
                  ELSE 'withdrawals' END AS bucket,
                count(*) AS count, sum(m.amount_cents) AS amount
         FROM cash_movement m WHERE m.tenant_id = ? AND m.session_id = ? GROUP BY bucket`,
      )
      .all(this.#tenantId, sessionId) as unknown as { bucket: 'entries' | 'withdrawals' | 'supplierPayments' | 'expenses'; count: number; amount: number }[];
    const bucket = (name: (typeof rows)[number]['bucket']): CountAndAmount => {
      const found = rows.find((candidate) => candidate.bucket === name);
      return { count: found?.count ?? 0, amountCents: found?.amount ?? 0 };
    };
    return { entries: bucket('entries'), withdrawals: bucket('withdrawals'), supplierPayments: bucket('supplierPayments'), expenses: bucket('expenses') };
  }

  /** Past sales cancelled whole in the session: those whose returns reached their total by the cut. */
  #cancelledSales(sessionId: string, cutAt: string): CountAndAmount {
    const row = this.#store
      .prepare(
        `SELECT count(*) AS count, coalesce(sum(refunded_here), 0) AS amount FROM (
           SELECT s.id, s.total_cents AS total, sum(r.total_cents) AS refunded_here,
                  (SELECT sum(r2.total_cents) FROM sale_return r2 WHERE r2.sale_id = s.id AND r2.occurred_at <= ?) AS refunded
           FROM sale_return r JOIN sale s ON s.id = r.sale_id
           WHERE r.tenant_id = ? AND r.cash_session_id = ?
           GROUP BY s.id
         ) WHERE refunded >= total`,
      )
      .get(cutAt, this.#tenantId, sessionId) as unknown as { count: number; amount: number };
    return { count: row.count, amountCents: row.amount };
  }

  /** Sales dropped before being charged while the session was open; this register has one drawer at a time. */
  #droppedSales(openedAt: string, cutAt: string): CountAndAmount {
    const rows = this.#store
      .prepare(`SELECT detail FROM audit_log WHERE tenant_id = ? AND action = 'sale.dropped_before_payment' AND occurred_at >= ? AND occurred_at <= ?`)
      .all(this.#tenantId, openedAt, cutAt) as unknown as { detail: string }[];
    const amountCents = rows.reduce((sum, { detail }) => sum + Number(/(\d+) cents/u.exec(detail)?.[1] ?? 0), 0);
    return { count: rows.length, amountCents };
  }

  /** Lines charged at a price that was not the catalog's, and the discount they gave, from the audit log. */
  #priceOverrides(sessionId: string): CountAndAmount {
    const rows = this.#store
      .prepare(
        `SELECT a.entity_id AS saleId, a.detail FROM audit_log a JOIN sale s ON s.id = a.entity_id
         WHERE a.tenant_id = ? AND a.action = 'sale.price_override' AND s.cash_session_id = ? AND s.status = 'completed'`,
      )
      .all(this.#tenantId, sessionId) as unknown as { saleId: string; detail: string }[];
    const quantity = this.#store.prepare('SELECT coalesce(sum(quantity_milli), 0) AS milli FROM sale_line WHERE sale_id = ? AND product_id = ? AND unit_price_e4 = ?');
    let count = 0;
    let discountE4Milli = 0n;
    for (const { saleId, detail } of rows) {
      const override = parsePriceOverride(detail);
      if (override === null) {
        continue;
      }
      const { milli } = quantity.get(saleId, override.productId, override.salePriceE4) as unknown as { milli: number };
      count += 1;
      discountE4Milli += BigInt(override.catalogPriceE4 - override.salePriceE4) * BigInt(milli);
    }
    return { count, amountCents: signedHalfUp(discountE4Milli, E4_MILLI_PER_CENT) };
  }

  /** «Varios» lines of the completed sales of the session. */
  #miscLines(sessionId: string): CountAndAmount {
    const row = this.#store
      .prepare(
        `SELECT count(*) AS count, coalesce(sum(l.line_total_cents), 0) AS amount FROM sale_line l JOIN sale s ON s.id = l.sale_id
         WHERE s.tenant_id = ? AND s.cash_session_id = ? AND s.status = 'completed' AND l.product_id = ?`,
      )
      .get(this.#tenantId, sessionId, MISC_PRODUCT_ID) as unknown as { count: number; amount: number };
    return { count: row.count, amountCents: row.amount };
  }
}
