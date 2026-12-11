import type { Unit } from '@pos-saas/money';

import type { UserSummary } from '../../shared/auth';
import {
  DAY_SALE_METHODS,
  type DaySale,
  type DaySaleMethod,
  type DaySalesList,
  type DaySalesMethodTotal,
  type DaySalesRequest,
  type DaySalesResult,
  type DaySalesTotals,
} from '../../shared/day-sales';
import { isRefusal, type OwnerGate } from '../auth/owner-gate';
import { ticketPrintedSql } from '../checkout/ticket-print-log';
import { formatFolio } from '../checkout/ticket/ticket';
import type { LocalStore } from '../local-store/local-store';
import { cancelledSaleSql, RETURN_IN_RANGE, returnOfCancelledSaleSql, SALE_IN_RANGE, SALE_MOMENT } from './cancelled-sale-sql';
import { resolvePeriod } from './period';

/**
 * Which sales and returns a list is about, as SQL on `sale s` and on `sale_return r`, with the moment that ends it: a
 * sale given back whole before that moment was cancelled inside the window and counts on neither side (ADR 0100).
 */
interface Window {
  readonly day: string | null;
  readonly sessionOpenedAt: string | null;
  readonly sales: string;
  readonly salesParams: readonly string[];
  readonly returns: string;
  readonly returnsParams: readonly string[];
  readonly end: string;
}

interface SaleRow {
  readonly id: string;
  readonly folio: number;
  readonly countedAt: string;
  readonly chargedAt: string;
  readonly businessDay: string | null;
  readonly movedFrom: string | null;
  readonly cashierName: string | null;
  readonly customerName: string | null;
  readonly totalCents: number;
  readonly refundedCents: number;
  readonly cancelledInside: number;
  readonly ticketPrinted: number;
}

interface LineRow {
  readonly saleId: string;
  readonly name: string;
  readonly unit: Unit;
  readonly quantityMilli: number;
  readonly totalCents: number;
  readonly returnedMilli: number;
}

interface MoneyRow {
  readonly saleId: string;
  readonly method: DaySaleMethod;
  readonly amountCents: number;
}

/** No session is open, so the list of the session is empty: a condition that is never true. */
const NOTHING = '0';

/**
 * «Ventas del día» of «Resumen» (E1-68, ADR 0100): every charged sale of a day or of the open cash session with its
 * ticket, how it was paid, whether it was cancelled or partly returned, and totals by way of payment that agree with
 * «Resumen» and with the cash cut. It only reads.
 *
 * The owner sees every sale. A cashier sees the sales they charged in the open session, as in «Mi turno» of «Resumen»,
 * unless they type the PIN of an owner (ADR 0047).
 */
export class DaySalesService {
  readonly #store: LocalStore;
  readonly #tenantId: string;
  readonly #gate: Pick<OwnerGate, 'authorize'>;
  readonly #now: () => Date;

  /**
   * @param store the open local database
   * @param tenantId the business
   * @param gate who approves a cashier that wants every sale
   * @param now the clock, so a test can move time
   */
  constructor(store: LocalStore, tenantId: string, gate: Pick<OwnerGate, 'authorize'>, now: () => Date = () => new Date()) {
    this.#store = store;
    this.#tenantId = tenantId;
    this.#gate = gate;
    this.#now = now;
  }

  /**
   * Lists the sales of a day or of the open session.
   *
   * @param request the day or the open session, and for a cashier the PIN of an owner
   * @param user who is signed in
   * @returns the list with its totals, or why a cashier was not given every sale
   * @throws RangeError if the day does not exist
   */
  list(request: DaySalesRequest, user: UserSummary): DaySalesResult {
    if (user.role === 'owner') {
      return { status: 'ok', list: this.#read(this.#windowOf(request), 'business') };
    }
    if (request.ownerPin !== undefined && request.ownerPin !== '') {
      const approval = this.#gate.authorize({
        user,
        ownerPin: request.ownerPin,
        deniedAction: 'report.day_sales_denied',
        entity: 'dashboard',
        entityId: 'day_sales',
        deniedDetail: 'asked for every sale of the day',
      });
      if (isRefusal(approval)) {
        return approval.status === 'locked' ? approval : { status: 'wrong_pin', attemptsLeft: approval.status === 'wrong_pin' ? approval.attemptsLeft : 0 };
      }
      return { status: 'ok', list: this.#read(this.#windowOf(request), 'business') };
    }
    return { status: 'ok', list: this.#read(this.#shiftWindow(user), 'shift') };
  }

  #windowOf(request: DaySalesRequest): Window {
    if (request.scope.kind === 'day') {
      const period = resolvePeriod('day', request.scope.day);
      const [from, to] = [new Date(period.fromMs).toISOString(), new Date(period.toMs).toISOString()];
      return {
        day: period.fromDay,
        sessionOpenedAt: null,
        sales: SALE_IN_RANGE,
        salesParams: [from, to],
        returns: RETURN_IN_RANGE,
        returnsParams: [from, to],
        end: to,
      };
    }
    const session = this.#openSession();
    return {
      day: null,
      sessionOpenedAt: session?.openedAt ?? null,
      sales: session === null ? NOTHING : 's.cash_session_id = ?',
      salesParams: session === null ? [] : [session.id],
      returns: session === null ? NOTHING : 'r.cash_session_id = ?',
      returnsParams: session === null ? [] : [session.id],
      end: this.#endOfNow(),
    };
  }

  /** A cashier without the PIN of an owner: the sales they charged and the returns they made in the open session. */
  #shiftWindow(user: UserSummary): Window {
    const session = this.#openSession();
    if (session === null) {
      return { day: null, sessionOpenedAt: null, sales: NOTHING, salesParams: [], returns: NOTHING, returnsParams: [], end: this.#endOfNow() };
    }
    return {
      day: null,
      sessionOpenedAt: session.openedAt,
      sales: 's.cash_session_id = ? AND s.cashier_id = ?',
      salesParams: [session.id, user.id],
      returns: 'r.cash_session_id = ? AND r.requested_by = ?',
      returnsParams: [session.id, user.id],
      end: this.#endOfNow(),
    };
  }

  /** A moment just after now, so a cancellation made this very millisecond already counts. */
  #endOfNow(): string {
    return new Date(this.#now().getTime() + 1).toISOString();
  }

  #openSession(): { id: string; openedAt: string } | null {
    return (
      (this.#store.prepare('SELECT id, opened_at AS openedAt FROM cash_session WHERE tenant_id = ? AND closed_at IS NULL').get(this.#tenantId) as unknown as
        | { id: string; openedAt: string }
        | undefined) ?? null
    );
  }

  #read(window: Window, scope: DaySalesList['scope']): DaySalesList {
    const rows = this.#store
      .prepare(
        `SELECT s.id, s.folio, ${SALE_MOMENT} AS countedAt, s.resolved_at AS chargedAt, s.business_day AS businessDay,
                (SELECT mv.from_day FROM sale_day_move mv WHERE mv.sale_id = s.id ORDER BY mv.rowid DESC LIMIT 1) AS movedFrom,
                (SELECT u.name FROM app_user u WHERE u.id = s.cashier_id) AS cashierName,
                (SELECT c.name FROM customer c WHERE c.id = s.customer_id) AS customerName,
                s.total_cents AS totalCents,
                (SELECT coalesce(sum(r.total_cents), 0) FROM sale_return r WHERE r.sale_id = s.id) AS refundedCents,
                ${cancelledSaleSql('s')} AS cancelledInside,
                ${ticketPrintedSql('s')} AS ticketPrinted
         FROM sale s
         WHERE s.tenant_id = ? AND s.status = 'completed' AND ${window.sales}
         ORDER BY ${SALE_MOMENT} DESC, s.folio DESC`,
      )
      .all(window.end, this.#tenantId, ...window.salesParams) as unknown as SaleRow[];
    const lines = this.#linesOf(window);
    const payments = this.#paymentsOf(window);
    const sales = rows.map((row): DaySale => {
      const own = payments.get(row.id) ?? [];
      return {
        saleId: row.id,
        folio: formatFolio(row.folio),
        countedAt: row.countedAt,
        chargedAt: row.chargedAt,
        backdatedTo: row.businessDay,
        movedFrom: row.movedFrom,
        cashierName: row.cashierName,
        customerName: row.customerName,
        payments: own,
        lines: lines.get(row.id) ?? [],
        totalCents: row.totalCents,
        refundedCents: row.refundedCents,
        status: row.refundedCents >= row.totalCents ? 'cancelled' : row.refundedCents > 0 ? 'returned' : 'completed',
        onCredit: own.some((payment) => payment.method === 'account'),
        counts: row.cancelledInside === 0,
        ticketPrinted: row.ticketPrinted === 1,
      };
    });
    return { scope, day: window.day, sessionOpenedAt: window.sessionOpenedAt, sales, totals: this.#totals(window, sales) };
  }

  #linesOf(window: Window): Map<string, DaySaleLine[]> {
    const rows = this.#store
      .prepare(
        `SELECT l.sale_id AS saleId, l.product_name AS name, l.unit, l.quantity_milli AS quantityMilli, l.line_total_cents AS totalCents,
                (SELECT coalesce(sum(rl.quantity_milli), 0) FROM sale_return_line rl WHERE rl.sale_line_id = l.id) AS returnedMilli
         FROM sale s JOIN sale_line l ON l.sale_id = s.id
         WHERE s.tenant_id = ? AND s.status = 'completed' AND ${window.sales}
         ORDER BY l.sale_id, l.line_number`,
      )
      .all(this.#tenantId, ...window.salesParams) as unknown as LineRow[];
    const bySale = new Map<string, DaySaleLine[]>();
    for (const { saleId, ...line } of rows) {
      const own = bySale.get(saleId) ?? [];
      own.push(line);
      bySale.set(saleId, own);
    }
    return bySale;
  }

  #paymentsOf(window: Window): Map<string, { method: DaySaleMethod; amountCents: number }[]> {
    const rows = this.#store
      .prepare(
        `SELECT p.sale_id AS saleId, CASE p.method WHEN 'card_manual' THEN 'card' ELSE p.method END AS method, sum(p.amount_cents) AS amountCents
         FROM sale s JOIN payment p ON p.sale_id = s.id
         WHERE s.tenant_id = ? AND s.status = 'completed' AND ${window.sales}
         GROUP BY p.sale_id, 2`,
      )
      .all(this.#tenantId, ...window.salesParams) as unknown as MoneyRow[];
    const bySale = new Map<string, { method: DaySaleMethod; amountCents: number }[]>();
    for (const row of rows) {
      const own = bySale.get(row.saleId) ?? [];
      own.push({ method: row.method, amountCents: row.amountCents });
      own.sort((a, b) => DAY_SALE_METHODS.indexOf(a.method) - DAY_SALE_METHODS.indexOf(b.method));
      bySale.set(row.saleId, own);
    }
    return bySale;
  }

  /**
   * What came in by each way of payment from the sales that count, less what went back by each way in the returns of the
   * window that count, which are also returns of sales of earlier days: the same arithmetic as «Resumen» and the cut.
   */
  #totals(window: Window, sales: readonly DaySale[]): DaySalesTotals {
    const counted = sales.filter((sale) => sale.counts);
    const cancelled = sales.filter((sale) => !sale.counts);
    const salesByMethod = new Map<DaySaleMethod, number>();
    for (const sale of counted) {
      for (const payment of sale.payments) {
        salesByMethod.set(payment.method, (salesByMethod.get(payment.method) ?? 0) + payment.amountCents);
      }
    }
    const keptReturn = `${window.returns} AND NOT ${returnOfCancelledSaleSql('r', window.sales)}`;
    const keptReturnParams = [...window.returnsParams, ...window.salesParams, window.end];
    const returns = this.#store
      .prepare(`SELECT count(*) AS count, coalesce(sum(r.total_cents), 0) AS total FROM sale_return r WHERE r.tenant_id = ? AND ${keptReturn}`)
      .get(this.#tenantId, ...keptReturnParams) as unknown as { count: number; total: number };
    const refunds = this.#store
      .prepare(
        `SELECT CASE rp.method WHEN 'card_manual' THEN 'card' ELSE rp.method END AS method, sum(rp.amount_cents) AS amountCents
         FROM sale_return r JOIN refund_payment rp ON rp.return_id = r.id
         WHERE r.tenant_id = ? AND ${keptReturn}
         GROUP BY 1`,
      )
      .all(this.#tenantId, ...keptReturnParams) as unknown as { method: DaySaleMethod; amountCents: number }[];
    const byMethod = DAY_SALE_METHODS.map((method): DaySalesMethodTotal => {
      const salesCents = salesByMethod.get(method) ?? 0;
      const refundsCents = refunds.find((row) => row.method === method)?.amountCents ?? 0;
      return { method, salesCents, refundsCents, netCents: salesCents - refundsCents };
    });
    const salesCents = counted.reduce((sum, sale) => sum + sale.totalCents, 0);
    return {
      salesCount: counted.length,
      salesCents,
      cancelledCount: cancelled.length,
      cancelledCents: cancelled.reduce((sum, sale) => sum + sale.totalCents, 0),
      returnsCount: returns.count,
      returnsCents: returns.total,
      netCents: salesCents - returns.total,
      byMethod,
    };
  }
}

type DaySaleLine = DaySale['lines'][number];
