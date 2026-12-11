import type { UserSummary } from '../../shared/auth';
import {
  MOVE_REASON_MAX_LENGTH,
  type MoveOptionsResult,
  type MoveSaleDayRequest,
  type MoveSaleDayResult,
  type MoveTargetDay,
} from '../../shared/sale-day-move';
import type { AuditLog } from '../audit/audit-log';
import { isRefusal, type OwnerGate } from '../auth/owner-gate';
import { formatFolio } from '../checkout/ticket/ticket';
import type { LocalStore } from '../local-store/local-store';
import { saleMomentSql } from '../reports/cancelled-sale-sql';
import { localDayOf, momentOnDay } from '../reports/period';
import { SyncOutbox } from '../sync/sync-outbox';
import { uuidV7 } from '../uuid-v7';

/** The days a sale may go to: today and the past days of the capture window, newest first (E1-60). */
export interface AllowedDays {
  allowed(): string[];
}

interface MovableSale {
  readonly id: string;
  readonly folio: number;
  readonly totalCents: number;
  readonly countedAt: string;
  readonly refundedCents: number;
}

/**
 * Moves a charged sale to another business day (E1-74, ADR 0105), for a sale rung up on the wrong day. The sale row and
 * every cut stay untouched: the move is a new row of `sale_day_move`, and every report reads the day of the latest move.
 *
 * - Only the owner, or a cashier with the PIN of an owner (ADR 0047); every move and every refusal goes to the audit log.
 * - The target is today or a past day of the capture window, never the day the sale already counts on.
 * - A sale with a return stays on its day: its refund already counted against it there, and moving only the sale would
 *   leave a negative day behind.
 * - The money stays in the cash session that charged it, which is the drawer that holds it, so every expected cash and
 *   every cut stays right; only «Resumen», «Ventas del día» and the income statement of both days change.
 * - The core hears of it in the same transaction (`sale.day_moved`), keyed by the id of the move, so a retry never moves it
 *   twice.
 */
export class SaleDayMoves {
  readonly #store: LocalStore;
  readonly #tenantId: string;
  readonly #gate: Pick<OwnerGate, 'authorize'>;
  readonly #audit: Pick<AuditLog, 'record'>;
  readonly #days: AllowedDays;
  readonly #outbox: SyncOutbox;
  readonly #now: () => Date;

  /**
   * @param store the open local database
   * @param tenantId the business
   * @param gate who approves a cashier
   * @param audit where every move is written down
   * @param days the days a session may capture, today first
   * @param now the clock, so a test can move time
   */
  constructor(
    store: LocalStore,
    tenantId: string,
    gate: Pick<OwnerGate, 'authorize'>,
    audit: Pick<AuditLog, 'record'>,
    days: AllowedDays,
    now: () => Date = () => new Date(),
  ) {
    this.#store = store;
    this.#tenantId = tenantId;
    this.#gate = gate;
    this.#audit = audit;
    this.#days = days;
    this.#outbox = new SyncOutbox(store, tenantId);
    this.#now = now;
  }

  /**
   * Says where a sale may go and whether its days already have their cut. It only reads.
   *
   * @param saleId the sale
   * @returns the days, or why the sale cannot move
   */
  options(saleId: string): MoveOptionsResult {
    const sale = this.#sale(saleId);
    if (sale === null) {
      return { status: 'not_found' };
    }
    if (sale.refundedCents > 0) {
      return { status: 'has_returns' };
    }
    const currentDay = localDayOf(Date.parse(sale.countedAt));
    const days: MoveTargetDay[] = this.#days
      .allowed()
      .filter((day) => day !== currentDay)
      .map((day) => ({ day, isCut: this.#isCut(day) }));
    return {
      status: 'ok',
      saleId: sale.id,
      folio: formatFolio(sale.folio),
      totalCents: sale.totalCents,
      currentDay,
      currentDayIsCut: this.#isCut(currentDay),
      days,
    };
  }

  /**
   * Moves a sale to another day.
   *
   * @param request the sale, the day, the reason, and for a cashier the PIN of an owner
   * @param user who is signed in
   * @returns `moved`, or why nothing changed
   * @throws TypeError if the reason is empty or too long
   */
  move(request: MoveSaleDayRequest, user: UserSummary): MoveSaleDayResult {
    const reason = request.reason.trim();
    if (reason === '' || reason.length > MOVE_REASON_MAX_LENGTH) {
      throw new TypeError(`Expected a reason of 1 to ${String(MOVE_REASON_MAX_LENGTH)} characters`);
    }
    const options = this.options(request.saleId);
    if (options.status !== 'ok') {
      return options;
    }
    if (!options.days.some((candidate) => candidate.day === request.toDay)) {
      return { status: 'day_not_allowed' };
    }
    const approval = this.#gate.authorize({
      user,
      ownerPin: request.ownerPin,
      deniedAction: 'sale.day_move_denied',
      entity: 'sale',
      entityId: request.saleId,
      deniedDetail: `asked to move the sale ${options.folio} from ${options.currentDay} to ${request.toDay}`,
    });
    if (isRefusal(approval)) {
      return approval;
    }
    const sale = this.#sale(request.saleId)!;
    const moveId = uuidV7();
    const occurredAt = this.#now().toISOString();
    const businessAt = new Date(momentOnDay(Date.parse(sale.countedAt), request.toDay)).toISOString();
    this.#store.transaction((connection) => {
      connection
        .prepare(
          `INSERT INTO sale_day_move (id, tenant_id, sale_id, from_day, to_day, business_at, moved_by, authorized_by, reason, occurred_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(moveId, this.#tenantId, sale.id, options.currentDay, request.toDay, businessAt, user.id, approval.ownerId, reason, occurredAt);
      this.#audit.record({
        userId: user.id,
        action: 'sale.day_moved',
        entity: 'sale',
        entityId: sale.id,
        detail: `${options.folio} from ${options.currentDay} to ${request.toDay}, ${String(sale.totalCents)} cents, approved by ${approval.ownerId}: ${reason}`,
      });
      this.#outbox.enqueue(
        'sale.day_moved',
        { moveId, saleId: sale.id, fromDate: options.currentDay, toDate: request.toDay, movedBy: user.id, authorizedBy: approval.ownerId, reason },
        occurredAt,
      );
    });
    return { status: 'moved', folio: options.folio, fromDay: options.currentDay, toDay: request.toDay, totalCents: sale.totalCents };
  }

  #sale(saleId: string): MovableSale | null {
    const row = this.#store
      .prepare(
        `SELECT s.id, s.folio, s.total_cents AS totalCents, ${saleMomentSql('s')} AS countedAt,
                (SELECT coalesce(sum(r.total_cents), 0) FROM sale_return r WHERE r.sale_id = s.id) AS refundedCents
         FROM sale s WHERE s.tenant_id = ? AND s.id = ? AND s.status = 'completed'`,
      )
      .get(this.#tenantId, saleId) as unknown as MovableSale | undefined;
    return row ?? null;
  }

  /** A day is cut when a cash session of that day has its cut and none of that day is still open. */
  #isCut(day: string): boolean {
    const row = this.#store
      .prepare(
        `SELECT count(*) FILTER (WHERE closed_at IS NOT NULL) AS cut, count(*) FILTER (WHERE closed_at IS NULL) AS open
         FROM cash_session WHERE tenant_id = ? AND coalesce(business_day, session_day, date(opened_at, '-6 hours')) = ?`,
      )
      .get(this.#tenantId, day) as unknown as { cut: number; open: number };
    return row.cut > 0 && row.open === 0;
  }
}
