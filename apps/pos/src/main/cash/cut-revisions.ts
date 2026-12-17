import { formatCents } from '@pos-saas/money';

import type { UserSummary } from '../../shared/auth';
import { countCash, type ExpectedCut } from '../../shared/cash';
import {
  CUT_REVISION_REASON_MAX_LENGTH,
  isWithinRevisionWindow,
  type CutDetail,
  type CutRevisionKind,
  type CutVersion,
  type ReviseCutRequest,
  type ReviseCutResult,
} from '../../shared/cut-revision';
import type { AuditLog } from '../audit/audit-log';
import { isRefusal, type OwnerGate } from '../auth/owner-gate';
import type { LocalStore } from '../local-store/local-store';
import { localDayOf } from '../reports/period';
import { SyncOutbox } from '../sync/sync-outbox';
import { uuidV7 } from '../uuid-v7';

interface CurrentCutSql {
  readonly id: string;
  readonly session_id: string;
  readonly cut_at: string;
  readonly cut_by_name: string;
  readonly expected_cash_cents: number;
  readonly expected_card_cents: number;
  readonly expected_transfer_cents: number;
  readonly counted_cash_cents: number;
  readonly counted_card_cents: number;
  readonly counted_transfer_cents: number;
  readonly original_cash_cents: number;
  readonly original_card_cents: number;
  readonly original_transfer_cents: number;
  readonly reason: string | null;
  readonly day: string;
}

interface RevisionSql {
  readonly id: string;
  readonly kind: CutRevisionKind;
  readonly revised_at: string;
  readonly revised_by_name: string;
  readonly authorized_by_name: string;
  readonly counted_cash_cents: number;
  readonly counted_card_cents: number;
  readonly counted_transfer_cents: number;
  readonly reason: string;
}

const AUDIT_ACTIONS: Readonly<Record<CutRevisionKind, string>> = { correction: 'cash_cut.corrected', redo: 'cash_cut.voided_and_redone' };

function requireCents(value: unknown, description: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`Expected ${description} as a whole number of cents of at least 0, got ${String(value)}`);
  }
  return value;
}

function describeCount(counted: ExpectedCut): string {
  return `efectivo ${formatCents(counted.cashCents)}, tarjeta ${formatCents(counted.cardCents)}, transferencias ${formatCents(counted.transferCents)}`;
}

function sameCount(first: ExpectedCut, second: ExpectedCut): boolean {
  return first.cashCents === second.cashCents && first.cardCents === second.cardCents && first.transferCents === second.transferCents;
}

/**
 * Corrects a cash cut, or voids it and counts it again (E1-78, ADR 0112). Nothing is edited or deleted: each revision is a
 * new row of `cash_cut_revision` and the latest one wins, so the original cut stays readable next to every change.
 *
 * - Only the owner, or a cashier with the PIN of an owner (ADR 0047); every revision and every refusal goes to the audit log
 *   with the count before and after and the reason.
 * - Only a cut whose day is today or one of the 7 days before.
 * - What the cut expected never changes, and neither do the sales or the cash movements of its session: a redo counts again
 *   the same closed session, so a sale made after the cut, in another session, is never pulled in.
 * - The core hears of it in the same transaction (`cash_cut.revised`), keyed by the id of the revision.
 */
export class CutRevisions {
  readonly #store: LocalStore;
  readonly #tenantId: string;
  readonly #gate: Pick<OwnerGate, 'authorize'>;
  readonly #audit: Pick<AuditLog, 'record'>;
  readonly #outbox: SyncOutbox;
  readonly #now: () => Date;

  /**
   * @param store the open local database
   * @param tenantId the business
   * @param gate who approves a cashier
   * @param audit where every revision is written down
   * @param now the clock that says which day is today, so a test can move it
   */
  constructor(store: LocalStore, tenantId: string, gate: Pick<OwnerGate, 'authorize'>, audit: Pick<AuditLog, 'record'>, now: () => Date = () => new Date()) {
    this.#store = store;
    this.#tenantId = tenantId;
    this.#gate = gate;
    this.#audit = audit;
    this.#outbox = new SyncOutbox(store, tenantId);
    this.#now = now;
  }

  /**
   * Reads a cut with every version of it. It only reads.
   *
   * @param cutId the cut
   * @returns the cut, or null when there is none with that id
   */
  detail(cutId: string): CutDetail | null {
    const cut = this.#cut(cutId);
    if (cut === null) {
      return null;
    }
    const original: CutVersion = {
      id: cut.id,
      kind: 'original',
      at: cut.cut_at,
      by: cut.cut_by_name,
      authorizedBy: null,
      counted: { cashCents: cut.original_cash_cents, cardCents: cut.original_card_cents, transferCents: cut.original_transfer_cents },
      reason: cut.reason,
    };
    const revisions = this.#revisions(cutId).map(
      (revision): CutVersion => ({
        id: revision.id,
        kind: revision.kind,
        at: revision.revised_at,
        by: revision.revised_by_name,
        authorizedBy: revision.authorized_by_name,
        counted: { cashCents: revision.counted_cash_cents, cardCents: revision.counted_card_cents, transferCents: revision.counted_transfer_cents },
        reason: revision.reason,
      }),
    );
    return {
      cutId: cut.id,
      businessDay: cut.day,
      expected: { cashCents: cut.expected_cash_cents, cardCents: cut.expected_card_cents, transferCents: cut.expected_transfer_cents },
      counted: { cashCents: cut.counted_cash_cents, cardCents: cut.counted_card_cents, transferCents: cut.counted_transfer_cents },
      versions: [original, ...revisions],
      canRevise: isWithinRevisionWindow(cut.day, this.#today()),
    };
  }

  /**
   * Corrects a cut or voids it and counts again.
   *
   * @param request the cut, the kind, the new count, the reason, and for a cashier the PIN of an owner
   * @param user who is signed in
   * @returns `revised` with the cut as it stands now, or why nothing changed
   * @throws TypeError if the reason is empty or too long
   * @throws RangeError if an amount or a count is not a whole number of cents or pieces
   */
  revise(request: ReviseCutRequest, user: UserSummary): ReviseCutResult {
    const reason = request.reason.trim();
    if (reason === '' || reason.length > CUT_REVISION_REASON_MAX_LENGTH) {
      throw new TypeError(`Expected a reason of 1 to ${String(CUT_REVISION_REASON_MAX_LENGTH)} characters`);
    }
    const { counted, denominations } = this.#newCount(request);
    const before = this.detail(request.cutId);
    if (before === null) {
      return { status: 'not_found' };
    }
    if (!before.canRevise) {
      return { status: 'too_old' };
    }
    if (request.kind === 'correction' && sameCount(before.counted, counted)) {
      return { status: 'unchanged' };
    }
    const approval = this.#gate.authorize({
      user,
      ownerPin: request.ownerPin,
      deniedAction: 'cash_cut.revision_denied',
      entity: 'cash_cut',
      entityId: request.cutId,
      deniedDetail: `asked for a ${request.kind} of the cut of ${before.businessDay}`,
    });
    if (isRefusal(approval)) {
      return approval;
    }
    this.#write(request.cutId, request.kind, before, counted, denominations, reason, user, approval.ownerId);
    return { status: 'revised', detail: this.detail(request.cutId)! };
  }

  #write(
    cutId: string,
    kind: CutRevisionKind,
    before: CutDetail,
    counted: ExpectedCut,
    denominations: Readonly<Record<number, number>> | null,
    reason: string,
    user: UserSummary,
    ownerId: string,
  ): void {
    const revisionId = uuidV7();
    const revisedAt = this.#now().toISOString();
    const previous = before.counted;
    const sessionId = this.#cut(cutId)!.session_id;
    this.#store.transaction((connection) => {
      connection
        .prepare(
          `INSERT INTO cash_cut_revision (id, tenant_id, cut_id, kind, counted_cash_cents, counted_card_cents, counted_transfer_cents,
             previous_cash_cents, previous_card_cents, previous_transfer_cents, denominations, reason, revised_by, authorized_by, revised_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          revisionId,
          this.#tenantId,
          cutId,
          kind,
          counted.cashCents,
          counted.cardCents,
          counted.transferCents,
          previous.cashCents,
          previous.cardCents,
          previous.transferCents,
          denominations === null ? null : JSON.stringify(denominations),
          reason,
          user.id,
          ownerId,
          revisedAt,
        );
      this.#audit.record({
        userId: user.id,
        action: AUDIT_ACTIONS[kind],
        entity: 'cash_cut',
        entityId: cutId,
        detail: `${user.name} ${kind === 'redo' ? 'anuló y rehizo' : 'corrigió'} el corte del ${before.businessDay}, aprobado por ${this.#nameOf(ownerId)}. Antes: ${describeCount(previous)}. Después: ${describeCount(counted)}. Motivo: ${reason}`,
      });
      this.#outbox.enqueue(
        'cash_cut.revised',
        {
          revisionId,
          cutId,
          sessionId,
          kind,
          counted,
          previousCounted: previous,
          denominations,
          reason,
          revisedBy: user.id,
          authorizedBy: ownerId,
        },
        revisedAt,
      );
    });
  }

  /** The new count: the typed cash of a correction, or the bills and coins of a redo. */
  #newCount(request: ReviseCutRequest): { counted: ExpectedCut; denominations: Readonly<Record<number, number>> | null } {
    const cardCents = requireCents(request.cardCountedCents, 'the card total');
    const transferCents = requireCents(request.transferCountedCents, 'the transfer total');
    if (request.kind === 'redo') {
      if (request.counts === undefined) {
        throw new RangeError('A redo counts the bills and coins again');
      }
      return { counted: { cashCents: countCash(request.counts), cardCents, transferCents }, denominations: request.counts };
    }
    return { counted: { cashCents: requireCents(request.cashCountedCents, 'the cash total'), cardCents, transferCents }, denominations: null };
  }

  #nameOf(userId: string): string {
    const row = this.#store.prepare('SELECT name FROM app_user WHERE id = ?').get(userId) as unknown as { name: string } | undefined;
    return row?.name ?? userId;
  }

  #today(): string {
    return localDayOf(this.#now().getTime());
  }

  #cut(cutId: string): CurrentCutSql | null {
    const row = this.#store
      .prepare(
        `SELECT c.id, c.session_id, c.cut_at, u.name AS cut_by_name, c.expected_cash_cents, c.expected_card_cents, c.expected_transfer_cents,
                c.counted_cash_cents, c.counted_card_cents, c.counted_transfer_cents, c.reason,
                o.counted_cash_cents AS original_cash_cents, o.counted_card_cents AS original_card_cents,
                o.counted_transfer_cents AS original_transfer_cents,
                coalesce(s.session_day, s.business_day, date(s.opened_at, '-6 hours')) AS day
         FROM cash_cut_current c
         JOIN cash_cut o ON o.id = c.id
         JOIN cash_session s ON s.id = c.session_id
         JOIN app_user u ON u.id = c.cut_by
         WHERE c.tenant_id = ? AND c.id = ?`,
      )
      .get(this.#tenantId, cutId) as unknown as CurrentCutSql | undefined;
    return row ?? null;
  }

  #revisions(cutId: string): RevisionSql[] {
    return this.#store
      .prepare(
        `SELECT r.id, r.kind, r.revised_at, ru.name AS revised_by_name, coalesce(au.name, r.authorized_by) AS authorized_by_name,
                r.counted_cash_cents, r.counted_card_cents, r.counted_transfer_cents, r.reason
         FROM cash_cut_revision r
         JOIN app_user ru ON ru.id = r.revised_by
         LEFT JOIN app_user au ON au.id = r.authorized_by
         WHERE r.tenant_id = ? AND r.cut_id = ?
         ORDER BY r.rowid`,
      )
      .all(this.#tenantId, cutId) as unknown as RevisionSql[];
  }
}
