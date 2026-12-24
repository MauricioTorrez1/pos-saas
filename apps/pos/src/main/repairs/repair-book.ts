import type { StatementSync } from 'node:sqlite';

import type { UserSummary } from '../../shared/auth';
import { cardFolioRegisterSegment } from '../../shared/card-folio';
import {
  canMoveRepair,
  FINAL_REPAIR_STATUSES,
  formatRepairFolio,
  isRepairStatus,
  MAX_REPAIR_ACCESSORIES,
  MAX_REPAIR_CUSTOMER_NAME,
  MAX_REPAIR_DEVICE,
  MAX_REPAIR_LONG_TEXT,
  MAX_REPAIR_SERIAL,
  MAX_REPAIRS_LISTED,
  normalizeRepairPhone,
  REPAIR_STATUS_LABELS,
  type ChangeRepairStatusRequest,
  type ChangeRepairStatusResult,
  type CreateRepairRequest,
  type CreateRepairResult,
  type RepairOrder,
  type RepairSearch,
  type RepairStatus,
  type RepairStatusChange,
  type RepairSummary,
} from '../../shared/repairs';
import type { AuditLog } from '../audit/audit-log';
import { isRefusal, type OwnerGate } from '../auth/owner-gate';
import type { CashSessionStore } from '../cash/cash-session-store';
import type { LocalStore } from '../local-store/local-store';
import { SyncOutbox } from '../sync/sync-outbox';
import { uuidV7 } from '../uuid-v7';

/** The register code until the core gives one (ADR 0027), the same `T1` of the sale and card folios. */
const PROVISIONAL_REGISTER_CODE = 'T1';

interface OrderRow {
  readonly id: string;
  readonly folio: string;
  readonly customer_id: string | null;
  readonly customer_name: string;
  readonly customer_phone: string;
  readonly device: string;
  readonly serial_number: string | null;
  readonly accessories: string | null;
  readonly reported_fault: string;
  readonly condition: string | null;
  readonly estimate_cents: number | null;
  readonly deposit_cents: number;
  readonly received_by: string;
  readonly received_by_name: string | null;
  readonly received_at: string;
  readonly status: RepairStatus;
  readonly quoted_cents: number | null;
  readonly times_printed: number;
}

interface ChangeRow {
  readonly id: string;
  readonly from_status: RepairStatus;
  readonly to_status: RepairStatus;
  readonly estimate_cents: number | null;
  readonly note: string | null;
  readonly changed_by: string;
  readonly changed_by_name: string | null;
  readonly changed_at: string;
}

/** What the repair book needs besides the database. */
export interface RepairBookDependencies {
  /** The prefix of the business, kept by the card folio book so both series share it (ADR 0126). */
  readonly folioPrefix: () => string;
  /** The code the core gave this register, or null while it is not connected. */
  readonly registerCode: () => string | null;
  /** The drawer, where a deposit comes in and a cancelled order gives it back. */
  readonly cash: Pick<CashSessionStore, 'findOpen' | 'writeMovement'>;
  readonly audit: Pick<AuditLog, 'record'>;
  readonly gate: Pick<OwnerGate, 'authorize'>;
  readonly now?: () => Date;
}

type Cleaned<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly message: string };

/**
 * The repair orders of this register (F2-17, F2-19, ADR 0132). An order is received offline with a folio of this register,
 * and moves only through the transitions of the state machine. The order and each change only add rows, and each one is
 * queued for the core in the same transaction that writes it. A cash deposit enters the open drawer as a cash entry, so
 * the cut counts it without knowing about repairs.
 */
export class RepairBook {
  readonly #store: LocalStore;
  readonly #tenantId: string;
  readonly #deps: RepairBookDependencies;
  readonly #outbox: SyncOutbox;
  readonly #highestSequence: StatementSync;
  readonly #byKey: StatementSync;
  readonly #insertOrder: StatementSync;
  readonly #insertChange: StatementSync;
  readonly #insertPrint: StatementSync;
  readonly #order: StatementSync;
  readonly #changes: StatementSync;
  readonly #recent: StatementSync;

  /**
   * @param store the open local database
   * @param tenantId the business
   * @param deps the folio identity, the drawer, the audit log and the owner gate
   */
  constructor(store: LocalStore, tenantId: string, deps: RepairBookDependencies) {
    this.#store = store;
    this.#tenantId = tenantId;
    this.#deps = deps;
    this.#outbox = new SyncOutbox(store, tenantId);
    // The counter is the last five characters; the prefix and the register before it may have changed over time.
    this.#highestSequence = store.prepare('SELECT coalesce(max(CAST(substr(folio, 10) AS INTEGER)), 0) AS highest FROM repair_order WHERE tenant_id = ?');
    this.#byKey = store.prepare('SELECT id FROM repair_order WHERE tenant_id = ? AND idempotency_key = ?');
    this.#insertOrder = store.prepare(`
      INSERT INTO repair_order (id, tenant_id, folio, idempotency_key, customer_id, customer_name, customer_phone, device, serial_number,
        accessories, reported_fault, condition, estimate_cents, deposit_cents, cash_movement_id, received_by, received_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    this.#insertChange = store.prepare(`
      INSERT INTO repair_status_change (id, tenant_id, order_id, step, from_status, to_status, estimate_cents, note, cash_movement_id,
        changed_by, authorized_by, changed_at)
      VALUES (?, ?, ?, (SELECT coalesce(max(step), 0) + 1 FROM repair_status_change WHERE order_id = ?), ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    this.#insertPrint = store.prepare('INSERT INTO repair_print (id, tenant_id, order_id, printed_by, printed_at) VALUES (?, ?, ?, ?, ?)');
    const select = `
      SELECT o.id, o.folio, o.customer_id, o.customer_name, o.customer_phone, o.device, o.serial_number, o.accessories, o.reported_fault,
        o.condition, o.estimate_cents, o.deposit_cents, o.received_by, u.name AS received_by_name, o.received_at,
        coalesce((SELECT c.to_status FROM repair_status_change c WHERE c.order_id = o.id ORDER BY c.step DESC LIMIT 1), 'received') AS status,
        (SELECT c.estimate_cents FROM repair_status_change c WHERE c.order_id = o.id AND c.to_status = 'quoted' ORDER BY c.step DESC LIMIT 1) AS quoted_cents,
        (SELECT count(*) FROM repair_print p WHERE p.order_id = o.id) AS times_printed
      FROM repair_order o LEFT JOIN app_user u ON u.id = o.received_by
      WHERE o.tenant_id = ?`;
    this.#order = store.prepare(`${select} AND o.id = ?`);
    this.#recent = store.prepare(`${select} ORDER BY o.received_at DESC, o.folio DESC LIMIT 2000`);
    this.#changes = store.prepare(`
      SELECT c.id, c.from_status, c.to_status, c.estimate_cents, c.note, c.changed_by, u.name AS changed_by_name, c.changed_at
      FROM repair_status_change c LEFT JOIN app_user u ON u.id = c.changed_by
      WHERE c.order_id = ? ORDER BY c.step
    `);
  }

  /**
   * Says which folio the next order will get.
   *
   * @returns the folio, such as `TLAP-RC1-00001`
   */
  peekFolio(): string {
    const { highest } = this.#highestSequence.get(this.#tenantId) as { highest: number };
    return this.#folio(highest + 1);
  }

  /**
   * Lists the orders, newest first. The text matches the whole folio, its number alone (`7` finds `…-00007`), part of the
   * name of the customer, or the digits of the phone.
   *
   * @param search the text and whether closed orders show too
   * @returns up to {@link MAX_REPAIRS_LISTED} orders
   */
  list(search: RepairSearch): RepairSummary[] {
    const rows = this.#recent.all(this.#tenantId) as unknown as OrderRow[];
    const matches = textMatcher(search.text);
    return rows
      .filter((row) => (search.filter === 'all' || !FINAL_REPAIR_STATUSES.includes(row.status)) && matches(row))
      .slice(0, MAX_REPAIRS_LISTED)
      .map((row) => ({
        id: row.id,
        folio: row.folio,
        status: row.status,
        customerName: row.customer_name,
        customerPhone: row.customer_phone,
        device: row.device,
        receivedAt: row.received_at,
      }));
  }

  /**
   * Reads one order with its history.
   *
   * @param orderId the order
   * @returns it, or null if it does not exist
   */
  get(orderId: string): RepairOrder | null {
    const row = this.#order.get(this.#tenantId, orderId) as OrderRow | undefined;
    return row === undefined ? null : this.#toOrder(row);
  }

  /**
   * Receives a device: gives it the next folio of this register and, with a deposit, brings the cash into the open drawer.
   * Sending the same idempotency key again returns the order already created.
   *
   * @param request what the customer left and what they said
   * @param user who receives it
   * @returns `created` with the order, or why not
   */
  create(request: CreateRepairRequest, user: UserSummary): CreateRepairResult {
    const existing = this.#byKey.get(this.#tenantId, request.idempotencyKey) as { id: string } | undefined;
    if (existing !== undefined) {
      return { status: 'created', order: this.get(existing.id)! };
    }
    const cleaned = cleanRequest(request);
    if (!cleaned.ok) {
      return { status: 'invalid', message: cleaned.message };
    }
    const order = cleaned.value;
    const session = order.depositCents > 0 ? this.#deps.cash.findOpen() : null;
    if (order.depositCents > 0 && session === null) {
      return { status: 'cash_closed' };
    }
    const id = uuidV7();
    const receivedAt = this.#now().toISOString();
    this.#store.transaction(() => {
      const { highest } = this.#highestSequence.get(this.#tenantId) as { highest: number };
      const next = this.#folio(highest + 1);
      const cashMovementId =
        session === null ? null : this.#deps.cash.writeMovement(session.id, 'in', order.depositCents, `Anticipo de reparación ${next}`, user.id, null);
      this.#insertOrder.run(id, this.#tenantId, next, request.idempotencyKey, order.customerId, order.customerName, order.customerPhone, order.device,
        order.serialNumber, order.accessories, order.reportedFault, order.condition, order.estimateCents, order.depositCents, cashMovementId, user.id, receivedAt);
      this.#outbox.enqueue(
        'repair_order.received',
        {
          orderId: id,
          folio: next,
          customerId: order.customerId,
          customerName: order.customerName,
          customerPhone: order.customerPhone,
          device: order.device,
          serialNumber: order.serialNumber,
          accessories: order.accessories,
          reportedFault: order.reportedFault,
          condition: order.condition,
          estimateCents: order.estimateCents,
          depositCents: order.depositCents,
          cashMovementId,
          receivedBy: user.id,
          receivedAt,
        },
        receivedAt,
      );
      this.#deps.audit.record({
        userId: user.id,
        action: 'repair.received',
        entity: 'repair_order',
        entityId: id,
        detail: `${next}: ${order.device}; deposit ${String(order.depositCents)} cents`,
      });
    });
    return { status: 'created', order: this.get(id)! };
  }

  /**
   * Moves an order to another state. Only the transitions of the table are allowed (F2-19); any other is refused and
   * written in the audit log. Moving to `quoted` needs the estimate. Cancelling needs an owner and gives the deposit back
   * in cash from the open drawer.
   *
   * @param request the order, the state the screen showed, the new state, the estimate and a note
   * @param user who changes it
   * @returns `changed` with the order, or why not
   */
  changeStatus(request: ChangeRepairStatusRequest, user: UserSummary): ChangeRepairStatusResult {
    const order = this.get(request.orderId);
    if (order === null) {
      return { status: 'not_found' };
    }
    const problem = this.#transitionProblem(order, request);
    if (problem !== null) {
      this.#deps.audit.record({
        userId: user.id,
        action: 'repair.transition_denied',
        entity: 'repair_order',
        entityId: order.id,
        detail: `${order.folio}: ${request.fromStatus} -> ${String(request.toStatus)} refused while ${order.status}`,
      });
      return { status: 'invalid', message: problem };
    }
    const note = cleanOptional(request.note, MAX_REPAIR_LONG_TEXT);
    if (note === undefined) {
      return { status: 'invalid', message: `La nota llega a ${String(MAX_REPAIR_LONG_TEXT)} caracteres.` };
    }
    const estimateCents = request.toStatus === 'quoted' ? request.estimateCents : null;
    if (request.toStatus === 'quoted' && (estimateCents === null || !Number.isSafeInteger(estimateCents) || estimateCents < 0)) {
      return { status: 'invalid', message: 'Escribe el presupuesto para cotizar.' };
    }
    const refundsDeposit = request.toStatus === 'cancelled' && order.depositCents > 0;
    const session = refundsDeposit ? this.#deps.cash.findOpen() : null;
    if (refundsDeposit && session === null) {
      return { status: 'cash_closed' };
    }
    let authorizedBy: string | null = null;
    if (request.toStatus === 'cancelled') {
      const approval = this.#deps.gate.authorize({
        user,
        ownerPin: request.ownerPin,
        deniedAction: 'repair.cancel_denied',
        entity: 'repair_order',
        entityId: order.id,
        deniedDetail: `tried to cancel ${order.folio}`,
      });
      if (isRefusal(approval)) {
        return approval;
      }
      authorizedBy = approval.ownerId === user.id ? null : approval.ownerId;
    }
    const changeId = uuidV7();
    const changedAt = this.#now().toISOString();
    this.#store.transaction(() => {
      const cashMovementId =
        session === null ? null : this.#deps.cash.writeMovement(session.id, 'out', order.depositCents, `Devolución de anticipo ${order.folio}`, user.id, authorizedBy);
      this.#insertChange.run(changeId, this.#tenantId, order.id, order.id, order.status, request.toStatus, estimateCents, note, cashMovementId, user.id, authorizedBy, changedAt);
      this.#outbox.enqueue(
        'repair_order.status_changed',
        { changeId, orderId: order.id, fromStatus: order.status, toStatus: request.toStatus, estimateCents, note, cashMovementId, changedBy: user.id, authorizedBy, changedAt },
        changedAt,
      );
      this.#deps.audit.record({
        userId: user.id,
        action: 'repair.status_changed',
        entity: 'repair_order',
        entityId: order.id,
        detail: `${order.folio}: ${order.status} -> ${request.toStatus}${estimateCents === null ? '' : ` (${String(estimateCents)} cents)`}`,
      });
    });
    return { status: 'changed', order: this.get(order.id)! };
  }

  /**
   * Notes that the receipt of an order was printed, to mark the next copies as reprints.
   *
   * @param orderId the order
   * @param userId who printed it
   * @returns the order and whether it was printed before, or null if it does not exist
   */
  recordPrint(orderId: string, userId: string): { readonly order: RepairOrder; readonly isReprint: boolean } | null {
    const order = this.get(orderId);
    if (order === null) {
      return null;
    }
    const now = this.#now().toISOString();
    this.#store.transaction(() => {
      this.#insertPrint.run(uuidV7(), this.#tenantId, orderId, userId, now);
      this.#deps.audit.record({ userId, action: 'repair.printed', entity: 'repair_order', entityId: orderId, detail: `${order.folio}, print ${String(order.timesPrinted + 1)}` });
    });
    return { order, isReprint: order.timesPrinted > 0 };
  }

  #transitionProblem(order: RepairOrder, request: ChangeRepairStatusRequest): string | null {
    if (!isRepairStatus(request.toStatus)) {
      return 'Ese estado no existe.';
    }
    if (order.status !== request.fromStatus) {
      return `La orden ${order.folio} ya está «${REPAIR_STATUS_LABELS[order.status]}». Revisa y vuelve a intentar.`;
    }
    if (!canMoveRepair(order.status, request.toStatus)) {
      return `Una orden «${REPAIR_STATUS_LABELS[order.status]}» no puede pasar a «${REPAIR_STATUS_LABELS[request.toStatus]}».`;
    }
    return null;
  }

  #folio(sequence: number): string {
    const registerCode = this.#deps.registerCode() ?? PROVISIONAL_REGISTER_CODE;
    return formatRepairFolio(this.#deps.folioPrefix(), cardFolioRegisterSegment(registerCode), sequence);
  }

  #now(): Date {
    return this.#deps.now?.() ?? new Date();
  }

  #toOrder(row: OrderRow): RepairOrder {
    const history = (this.#changes.all(row.id) as unknown as ChangeRow[]).map(
      (change): RepairStatusChange => ({
        id: change.id,
        fromStatus: change.from_status,
        toStatus: change.to_status,
        estimateCents: change.estimate_cents,
        note: change.note,
        changedBy: change.changed_by,
        changedByName: change.changed_by_name ?? 'Usuario',
        changedAt: change.changed_at,
      }),
    );
    return {
      id: row.id,
      folio: row.folio,
      status: row.status,
      customerId: row.customer_id,
      customerName: row.customer_name,
      customerPhone: row.customer_phone,
      device: row.device,
      serialNumber: row.serial_number,
      accessories: row.accessories,
      reportedFault: row.reported_fault,
      condition: row.condition,
      estimateCents: row.quoted_cents ?? row.estimate_cents,
      depositCents: row.deposit_cents,
      receivedBy: row.received_by,
      receivedByName: row.received_by_name ?? 'Usuario',
      receivedAt: row.received_at,
      timesPrinted: row.times_printed,
      history,
    };
  }
}

/** The fields of a new order once trimmed and checked. */
interface CleanOrder {
  readonly customerId: string | null;
  readonly customerName: string;
  readonly customerPhone: string;
  readonly device: string;
  readonly serialNumber: string | null;
  readonly accessories: string | null;
  readonly reportedFault: string;
  readonly condition: string | null;
  readonly estimateCents: number | null;
  readonly depositCents: number;
}

/** Collapses the spaces of a text. @returns the text, or null when it is empty */
function squeeze(text: string | null): string | null {
  const clean = (text ?? '').trim().replace(/\s+/gu, ' ');
  return clean === '' ? null : clean;
}

/** @returns the text cleaned, null when empty, or undefined when it is longer than the limit */
function cleanOptional(text: string | null, limit: number): string | null | undefined {
  const clean = squeeze(text);
  return clean !== null && clean.length > limit ? undefined : clean;
}

function cleanRequest(request: CreateRepairRequest): Cleaned<CleanOrder> {
  const fail = (message: string): Cleaned<CleanOrder> => ({ ok: false, message });
  const customerName = squeeze(request.customerName);
  if (customerName === null || customerName.length > MAX_REPAIR_CUSTOMER_NAME) {
    return fail('Escribe el nombre del cliente.');
  }
  const customerPhone = normalizeRepairPhone(request.customerPhone);
  if (customerPhone === null) {
    return fail('Escribe un teléfono de 10 dígitos para avisarle.');
  }
  const device = squeeze(request.device);
  if (device === null || device.length > MAX_REPAIR_DEVICE) {
    return fail('Escribe qué equipo deja (por ejemplo «Taladro Truper 1/2»).');
  }
  const reportedFault = squeeze(request.reportedFault);
  if (reportedFault === null || reportedFault.length > MAX_REPAIR_LONG_TEXT) {
    return fail('Escribe qué falla reporta el cliente.');
  }
  const serialNumber = cleanOptional(request.serialNumber, MAX_REPAIR_SERIAL);
  const accessories = cleanOptional(request.accessories, MAX_REPAIR_ACCESSORIES);
  const condition = cleanOptional(request.condition, MAX_REPAIR_LONG_TEXT);
  if (serialNumber === undefined || accessories === undefined || condition === undefined) {
    return fail('Uno de los datos es demasiado largo.');
  }
  const { estimateCents, depositCents } = request;
  if (estimateCents !== null && (!Number.isSafeInteger(estimateCents) || estimateCents < 0)) {
    return fail('El presupuesto no es válido.');
  }
  if (!Number.isSafeInteger(depositCents) || depositCents < 0) {
    return fail('El anticipo no es válido.');
  }
  if (estimateCents !== null && depositCents > estimateCents) {
    return fail('El anticipo no puede pasar el presupuesto.');
  }
  return {
    ok: true,
    value: { customerId: request.customerId, customerName, customerPhone, device, serialNumber, accessories, reportedFault, condition, estimateCents, depositCents },
  };
}

/** Builds the test of the search text. @returns a function that tells whether a row matches */
function textMatcher(text: string): (row: OrderRow) => boolean {
  const query = text.trim().toUpperCase();
  if (query === '') {
    return () => true;
  }
  // Digits alone are a folio number or part of a phone, never a piece of «1/2"» in the name of a device.
  if (/^[\d\s-]+$/u.test(query)) {
    const digits = query.replace(/\D/gu, '');
    const number = digits.length <= 5 ? Number(digits) : null;
    return (row) => (number !== null && Number(row.folio.slice(-5)) === number) || (digits.length >= 4 && row.customer_phone.includes(digits));
  }
  const words = foldAccents(query);
  return (row) => row.folio === query || foldAccents(row.customer_name.toUpperCase()).includes(words) || foldAccents(row.device.toUpperCase()).includes(words);
}

function foldAccents(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '');
}
