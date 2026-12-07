import type { StatementSync } from 'node:sqlite';

import { lineTotals, MoneyError, quantityOf, saleTotals, type TaxFactor, type Unit } from '@pos-saas/money';

import {
  formatLayawayFolio,
  LAYAWAY_DAYS,
  MAX_LAYAWAY_REASON,
  minimumDeposit,
  type CancelLayawayRequest,
  type CreateLayawayRequest,
  type CreateLayawayResult,
  type ExtendLayawayRequest,
  type Layaway,
  type LayawayActionResult,
  type LayawayLine,
  type LayawayMovement,
  type LayawayPaymentRequest,
  type LayawayStatus,
} from '../../shared/accounts';
import type { UserSummary } from '../../shared/auth';
import type { CatalogProduct } from '../../shared/pos-api';
import { addDays, localDay } from '../../shared/quotes';
import type { AuditLog } from '../audit/audit-log';
import { isRefusal, type OwnerGate } from '../auth/owner-gate';
import type { SaleRecorder } from '../checkout/sale-recorder';
import { formatFolio } from '../checkout/ticket/ticket';
import { paymentProblem } from '../customers/account-book';
import type { LocalStore } from '../local-store/local-store';
import { uuidV7 } from '../uuid-v7';

const MILLI_PER_UNIT = 1000;
const MAX_LINES = 200;
const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/u;

interface LayawayRow {
  readonly id: string;
  readonly folio: number;
  readonly customer_id: string;
  readonly customer_name: string;
  readonly subtotal_cents: number;
  readonly tax_cents: number;
  readonly total_cents: number;
  readonly expires_on: string;
  readonly created_at: string;
  readonly paid_cents: number;
  readonly refunded_cents: number;
  readonly closing_status: 'delivered' | 'cancelled' | null;
  readonly sale_folio: number | null;
  readonly extended_to: string | null;
}

interface LineRow {
  readonly id: string;
  readonly product_id: string;
  readonly product_name: string;
  readonly unit: Unit;
  readonly quantity_milli: number;
  readonly unit_price_e4: number;
  readonly tax_factor: TaxFactor;
  readonly tax_rate_bp: number | null;
  readonly subtotal_cents: number;
  readonly tax_cents: number;
  readonly total_cents: number;
}

interface MovementRow {
  readonly id: string;
  readonly kind: 'payment' | 'refund';
  readonly method: LayawayMovement['method'];
  readonly amount_cents: number;
  readonly reference: string | null;
  readonly recorded_at: string;
}

/** What the layaway book needs besides the database. */
export interface LayawayBookDependencies {
  readonly catalog: { findById(id: string): CatalogProduct | null };
  readonly sales: Pick<SaleRecorder, 'savePendingPayment' | 'markCompleted'>;
  readonly audit: Pick<AuditLog, 'record'>;
  readonly gate: Pick<OwnerGate, 'authorize'>;
  /** The open cash session, where deposits and refunds are counted; null when the cash is closed. */
  readonly openSessionId: () => string | null;
  readonly now?: () => Date;
}

/**
 * The layaways of this register (F2-08, ADR 0093). A layaway keeps the goods for a customer who pays them over time. It is
 * a document of its own, apart from the stock ledger: the goods stay in the store, so nothing moves until the pickup, which
 * is an ordinary sale paid with `layaway`. The money of each payment and refund is counted in the cut of its cash session.
 */
export class LayawayBook {
  readonly #store: LocalStore;
  readonly #tenantId: string;
  readonly #deps: LayawayBookDependencies;
  readonly #customer: StatementSync;
  readonly #nextFolio: StatementSync;
  readonly #insertLayaway: StatementSync;
  readonly #insertLine: StatementSync;
  readonly #insertMovement: StatementSync;
  readonly #insertEvent: StatementSync;
  readonly #rows: StatementSync;
  readonly #lines: StatementSync;
  readonly #movements: StatementSync;
  readonly #saleByKey: StatementSync;
  readonly #reserved: StatementSync;

  /**
   * @param store the open local database
   * @param tenantId the business
   * @param deps the catalog, the sales, the audit log, the owner gate and the open cash session
   */
  constructor(store: LocalStore, tenantId: string, deps: LayawayBookDependencies) {
    this.#store = store;
    this.#tenantId = tenantId;
    this.#deps = deps;
    this.#customer = store.prepare('SELECT name, erased_at FROM customer WHERE tenant_id = ? AND id = ?');
    this.#nextFolio = store.prepare('SELECT coalesce(max(folio), 0) + 1 AS next FROM layaway WHERE tenant_id = ?');
    this.#insertLayaway = store.prepare(`
      INSERT INTO layaway (id, tenant_id, folio, customer_id, subtotal_cents, tax_cents, total_cents, expires_on, created_by, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    this.#insertLine = store.prepare(`
      INSERT INTO layaway_line (id, tenant_id, layaway_id, line_number, product_id, product_name, unit, quantity_milli, unit_price_e4,
        tax_factor, tax_rate_bp, subtotal_cents, tax_cents, total_cents)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    this.#insertMovement = store.prepare(`
      INSERT INTO layaway_payment (id, tenant_id, layaway_id, kind, method, amount_cents, reference, cash_session_id, recorded_by, recorded_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    this.#insertEvent = store.prepare(`
      INSERT INTO layaway_event (id, tenant_id, layaway_id, status, sale_id, note, expires_on, retained_cents, user_id, authorized_by, occurred_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const select = `
      SELECT l.id, l.folio, l.customer_id, c.name AS customer_name, l.subtotal_cents, l.tax_cents, l.total_cents, l.expires_on, l.created_at,
        coalesce((SELECT sum(amount_cents) FROM layaway_payment p WHERE p.layaway_id = l.id AND p.kind = 'payment'), 0) AS paid_cents,
        coalesce((SELECT sum(amount_cents) FROM layaway_payment p WHERE p.layaway_id = l.id AND p.kind = 'refund'), 0) AS refunded_cents,
        (SELECT status FROM layaway_event e WHERE e.layaway_id = l.id AND e.status IN ('delivered', 'cancelled')) AS closing_status,
        (SELECT s.folio FROM layaway_event e JOIN sale s ON s.id = e.sale_id WHERE e.layaway_id = l.id AND e.status = 'delivered') AS sale_folio,
        (SELECT e.expires_on FROM layaway_event e WHERE e.layaway_id = l.id AND e.status = 'extended' ORDER BY e.occurred_at DESC, e.id DESC LIMIT 1) AS extended_to
      FROM layaway l JOIN customer c ON c.id = l.customer_id
      WHERE l.tenant_id = ?`;
    this.#rows = store.prepare(`${select} ORDER BY l.folio DESC LIMIT 500`);
    this.#lines = store.prepare(`
      SELECT id, product_id, product_name, unit, quantity_milli, unit_price_e4, tax_factor, tax_rate_bp, subtotal_cents, tax_cents, total_cents
      FROM layaway_line WHERE layaway_id = ? ORDER BY line_number
    `);
    this.#movements = store.prepare(`
      SELECT id, kind, method, amount_cents, reference, recorded_at FROM layaway_payment WHERE layaway_id = ? ORDER BY recorded_at, id
    `);
    this.#saleByKey = store.prepare('SELECT id, status FROM sale WHERE tenant_id = ? AND idempotency_key = ?');
    this.#reserved = store.prepare(`
      SELECT coalesce(sum(ll.quantity_milli), 0) AS milli FROM layaway_line ll JOIN layaway l ON l.id = ll.layaway_id
      WHERE ll.tenant_id = ? AND ll.product_id = ?
        AND NOT EXISTS (SELECT 1 FROM layaway_event e WHERE e.layaway_id = l.id AND e.status IN ('delivered', 'cancelled'))
        AND coalesce((SELECT e.expires_on FROM layaway_event e WHERE e.layaway_id = l.id AND e.status = 'extended'
                      ORDER BY e.occurred_at DESC, e.id DESC LIMIT 1), l.expires_on) >= ?
    `);
  }

  /**
   * Lists the layaways, newest first.
   *
   * @param includeClosed whether delivered and cancelled ones are listed too
   * @returns the layaways with their lines and movements
   */
  list(includeClosed: boolean): Layaway[] {
    const rows = this.#rows.all(this.#tenantId) as unknown as LayawayRow[];
    return rows.map((row) => this.#toLayaway(row)).filter(({ status }) => includeClosed || status === 'open' || status === 'expired');
  }

  /**
   * Reads one layaway.
   *
   * @param layawayId the layaway
   * @returns it, or null if it does not exist
   */
  get(layawayId: string): Layaway | null {
    const row = (this.#rows.all(this.#tenantId) as unknown as LayawayRow[]).find(({ id }) => id === layawayId);
    return row === undefined ? null : this.#toLayaway(row);
  }

  /**
   * Says how much of a product open layaways keep. Expired layaways stop keeping their goods.
   *
   * @param productId the product
   * @returns the quantity in thousandths
   */
  reservedMilli(productId: string): number {
    return (this.#reserved.get(this.#tenantId, productId, this.#today()) as { milli: number }).milli;
  }

  /**
   * Sets goods aside for a customer with a first payment of at least 10 % (F2-08). The prices are the ones the sale on the
   * screen showed; each line is priced again here so its totals follow ADR 0023.
   *
   * @param request the customer, the lines, the deposit and how it was paid
   * @param user who made it
   * @returns `created` with the layaway, or why not
   */
  create(request: CreateLayawayRequest, user: UserSummary): CreateLayawayResult {
    const customer = this.#customer.get(this.#tenantId, request.customerId) as { name: string; erased_at: string | null } | undefined;
    if (customer === undefined || customer.erased_at !== null) {
      return { status: 'invalid', message: 'Elige un cliente registrado para apartar.' };
    }
    const priced = this.#price(request.lines);
    if (typeof priced === 'string') {
      return { status: 'invalid', message: priced };
    }
    const minimum = minimumDeposit(priced.totalCents);
    if (!Number.isSafeInteger(request.depositCents) || request.depositCents < minimum || request.depositCents > priced.totalCents) {
      return { status: 'invalid', message: `El anticipo va de ${pesos(minimum)} (10 %) a ${pesos(priced.totalCents)}.` };
    }
    const problem = paymentProblem({ customerId: request.customerId, amountCents: request.depositCents, method: request.method, reference: request.reference });
    if (problem !== null) {
      return { status: 'invalid', message: problem };
    }
    const sessionId = this.#deps.openSessionId();
    if (sessionId === null) {
      return { status: 'cash_closed' };
    }
    const id = uuidV7();
    const now = this.#now().toISOString();
    this.#store.transaction(() => {
      const { next: folio } = this.#nextFolio.get(this.#tenantId) as { next: number };
      this.#insertLayaway.run(id, this.#tenantId, folio, request.customerId, priced.subtotalCents, priced.taxCents, priced.totalCents,
        addDays(this.#today(), LAYAWAY_DAYS), user.id, now);
      priced.lines.forEach((line, index) => {
        this.#insertLine.run(uuidV7(), this.#tenantId, id, index + 1, line.product.id, line.product.name, line.product.unit, line.quantityMilli,
          line.unitPriceE4, line.product.taxRate.factor, line.product.taxRate.rateBp, line.subtotalCents, line.taxCents, line.totalCents);
      });
      this.#insertEvent.run(uuidV7(), this.#tenantId, id, 'open', null, null, null, null, user.id, null, now);
      this.#writeMovement(id, 'payment', request.method, request.depositCents, request.reference, sessionId, user.id, now);
      this.#deps.audit.record({
        userId: user.id,
        action: 'layaway.created',
        entity: 'layaway',
        entityId: id,
        detail: `${formatLayawayFolio(folio)} of ${priced.totalCents} cents with a deposit of ${request.depositCents} by ${request.method}`,
      });
    });
    return { status: 'created', layaway: this.get(id)! };
  }

  /**
   * Records a payment toward an open layaway. It never passes what is left to pay.
   *
   * @param request the layaway, the amount and how it was paid
   * @param user who collected it
   * @returns `done` with the layaway, or why not
   */
  pay(request: LayawayPaymentRequest, user: UserSummary): LayawayActionResult {
    const layaway = this.get(request.layawayId);
    if (layaway === null) {
      return { status: 'not_found' };
    }
    if (layaway.status === 'delivered' || layaway.status === 'cancelled') {
      return { status: 'invalid', message: `El apartado ${layaway.folio} ya está cerrado.` };
    }
    if (!Number.isSafeInteger(request.amountCents) || request.amountCents <= 0 || request.amountCents > layaway.balanceCents) {
      return { status: 'invalid', message: `Falta pagar ${pesos(layaway.balanceCents)}; el abono no puede pasarlo.` };
    }
    const problem = paymentProblem({ customerId: layaway.customerId, amountCents: request.amountCents, method: request.method, reference: request.reference });
    if (problem !== null) {
      return { status: 'invalid', message: problem };
    }
    const sessionId = this.#deps.openSessionId();
    if (sessionId === null) {
      return { status: 'cash_closed' };
    }
    const now = this.#now().toISOString();
    this.#store.transaction(() => {
      this.#writeMovement(layaway.id, 'payment', request.method, request.amountCents, request.reference, sessionId, user.id, now);
      this.#deps.audit.record({
        userId: user.id,
        action: 'layaway.payment',
        entity: 'layaway',
        entityId: layaway.id,
        detail: `${request.amountCents} cents by ${request.method}; ${layaway.balanceCents - request.amountCents} cents left`,
      });
    });
    return { status: 'done', layaway: this.get(layaway.id)! };
  }

  /**
   * Hands the goods over once everything is paid (F2-08). The pickup is a sale paid with `layaway` for its whole total: the
   * stock leaves the store now, the income is recognized now, and the cut does not count it again. The layaway id is the
   * idempotency key of that sale, so a pickup cut short by a power failure finishes the same sale instead of a second one.
   *
   * @param layawayId the layaway
   * @param user who hands it over
   * @returns `done` with the layaway and its sale, or why not
   */
  deliver(layawayId: string, user: UserSummary): LayawayActionResult {
    const layaway = this.get(layawayId);
    if (layaway === null) {
      return { status: 'not_found' };
    }
    if (layaway.status === 'delivered' || layaway.status === 'cancelled') {
      return { status: 'invalid', message: `El apartado ${layaway.folio} ya está cerrado.` };
    }
    if (layaway.balanceCents > 0) {
      return { status: 'invalid', message: `Falta pagar ${pesos(layaway.balanceCents)} antes de entregar.` };
    }
    const sessionId = this.#deps.openSessionId();
    if (sessionId === null) {
      return { status: 'cash_closed' };
    }
    const saleId = this.#completeSale(layaway, sessionId, user);
    const now = this.#now().toISOString();
    this.#store.transaction(() => {
      this.#insertEvent.run(uuidV7(), this.#tenantId, layaway.id, 'delivered', saleId, null, null, null, user.id, null, now);
      this.#deps.audit.record({ userId: user.id, action: 'layaway.delivered', entity: 'layaway', entityId: layaway.id, detail: `${layaway.folio} became sale ${saleId}` });
    });
    return { status: 'done', layaway: this.get(layaway.id)! };
  }

  /**
   * Cancels a layaway with a reason. A cashier needs the PIN of an owner. What was paid goes back in cash from the drawer,
   * less what the owner decides to keep (never more than was paid).
   *
   * @param request the layaway, the reason, what is kept and the PIN
   * @param user who cancels it
   * @returns `done` with the layaway, or why not
   */
  cancel(request: CancelLayawayRequest, user: UserSummary): LayawayActionResult {
    const layaway = this.get(request.layawayId);
    if (layaway === null) {
      return { status: 'not_found' };
    }
    if (layaway.status === 'delivered' || layaway.status === 'cancelled') {
      return { status: 'invalid', message: `El apartado ${layaway.folio} ya está cerrado.` };
    }
    const reason = request.reason.trim().replace(/\s+/gu, ' ');
    if (reason === '' || reason.length > MAX_LAYAWAY_REASON) {
      return { status: 'invalid', message: 'Escribe por qué se cancela el apartado.' };
    }
    if (!Number.isSafeInteger(request.retainedCents) || request.retainedCents < 0 || request.retainedCents > layaway.paidCents) {
      return { status: 'invalid', message: `Lo que se queda la tienda va de $0.00 a ${pesos(layaway.paidCents)}.` };
    }
    const sessionId = this.#deps.openSessionId();
    const refundCents = layaway.paidCents - request.retainedCents;
    if (refundCents > 0 && sessionId === null) {
      return { status: 'cash_closed' };
    }
    const approval = this.#deps.gate.authorize({
      user,
      ownerPin: request.ownerPin,
      deniedAction: 'layaway.cancel_denied',
      entity: 'layaway',
      entityId: layaway.id,
      deniedDetail: `tried to cancel ${layaway.folio}`,
    });
    if (isRefusal(approval)) {
      return approval;
    }
    const now = this.#now().toISOString();
    this.#store.transaction(() => {
      if (refundCents > 0) {
        this.#writeMovement(layaway.id, 'refund', 'cash', refundCents, null, sessionId!, user.id, now);
      }
      this.#insertEvent.run(uuidV7(), this.#tenantId, layaway.id, 'cancelled', null, reason, null, request.retainedCents, user.id, approval.ownerId, now);
      this.#deps.audit.record({
        userId: user.id,
        action: 'layaway.cancelled',
        entity: 'layaway',
        entityId: layaway.id,
        detail: `${layaway.folio}: ${refundCents} cents back in cash, ${request.retainedCents} kept; approved by ${approval.ownerId}`,
      });
    });
    return { status: 'done', layaway: this.get(layaway.id)! };
  }

  /**
   * Moves the last day of a layaway, which only an owner does. An expired layaway reserves its goods again.
   *
   * @param request the layaway, the new last day and the PIN
   * @param user who asks
   * @returns `done` with the layaway, or why not
   */
  extend(request: ExtendLayawayRequest, user: UserSummary): LayawayActionResult {
    const layaway = this.get(request.layawayId);
    if (layaway === null) {
      return { status: 'not_found' };
    }
    if (layaway.status === 'delivered' || layaway.status === 'cancelled') {
      return { status: 'invalid', message: `El apartado ${layaway.folio} ya está cerrado.` };
    }
    const today = this.#today();
    if (!DAY_PATTERN.test(request.expiresOn) || request.expiresOn < today || request.expiresOn > addDays(today, 365)) {
      return { status: 'invalid', message: 'Elige un día entre hoy y dentro de un año.' };
    }
    const approval = this.#deps.gate.authorize({
      user,
      ownerPin: request.ownerPin,
      deniedAction: 'layaway.extend_denied',
      entity: 'layaway',
      entityId: layaway.id,
      deniedDetail: `tried to extend ${layaway.folio}`,
    });
    if (isRefusal(approval)) {
      return approval;
    }
    const now = this.#now().toISOString();
    this.#store.transaction(() => {
      this.#insertEvent.run(uuidV7(), this.#tenantId, layaway.id, 'extended', null, null, request.expiresOn, null, user.id, approval.ownerId, now);
      this.#deps.audit.record({ userId: user.id, action: 'layaway.extended', entity: 'layaway', entityId: layaway.id, detail: `${layaway.folio} to ${request.expiresOn}; approved by ${approval.ownerId}` });
    });
    return { status: 'done', layaway: this.get(layaway.id)! };
  }

  #completeSale(layaway: Layaway, sessionId: string, user: UserSummary): string {
    const existing = this.#saleByKey.get(this.#tenantId, layaway.id) as { id: string; status: string } | undefined;
    if (existing?.status === 'completed') {
      return existing.id;
    }
    const saleId = existing?.id ?? uuidV7();
    const lines = this.#lines.all(layaway.id) as unknown as LineRow[];
    const row = (this.#rows.all(this.#tenantId) as unknown as LayawayRow[]).find(({ id }) => id === layaway.id)!;
    this.#deps.sales.savePendingPayment({
      saleId,
      idempotencyKey: layaway.id,
      lines: lines.map((line) => ({
        id: uuidV7(),
        productId: line.product_id,
        productName: line.product_name,
        quantity: quantityOf(line.quantity_milli, line.unit),
        unitPriceE4: line.unit_price_e4,
        totals: {
          subtotalCents: line.subtotal_cents,
          taxCents: line.tax_cents,
          totalCents: line.total_cents,
          taxRate: { factor: line.tax_factor, rateBp: line.tax_rate_bp ?? 0 },
        },
      })),
      subtotalCents: row.subtotal_cents,
      taxCents: row.tax_cents,
      totalCents: row.total_cents,
      cashSessionId: sessionId,
      cashierId: user.id,
      customerId: layaway.customerId,
    });
    this.#deps.sales.markCompleted(saleId, [{ method: 'layaway', amountCents: row.total_cents, reference: null }]);
    return saleId;
  }

  #writeMovement(layawayId: string, kind: 'payment' | 'refund', method: LayawayMovement['method'], amountCents: number,
    reference: string | null, sessionId: string, userId: string, now: string): void {
    this.#insertMovement.run(uuidV7(), this.#tenantId, layawayId, kind, method, amountCents, method === 'cash' ? null : reference?.trim() ?? null,
      sessionId, userId, now);
  }

  /** Prices the lines at the prices the screen showed, joining repeated products. @returns the lines and totals, or what is wrong */
  #price(requested: CreateLayawayRequest['lines']): PricedLayaway | string {
    if (requested.length === 0 || requested.length > MAX_LINES) {
      return 'Agrega a la venta los productos que se apartan.';
    }
    const lines: PricedLine[] = [];
    try {
      for (const { productId, quantityMilli, unitPriceE4 } of requested) {
        const product = this.#deps.catalog.findById(productId);
        if (product === null) {
          return 'Un producto ya no se vende. Quítalo de la venta y aparta otra vez.';
        }
        if (!Number.isSafeInteger(quantityMilli) || quantityMilli <= 0 || (product.unit === 'piece' && quantityMilli % MILLI_PER_UNIT !== 0)) {
          return `Revisa la cantidad de ${product.name}.`;
        }
        if (!Number.isSafeInteger(unitPriceE4) || unitPriceE4 < 0) {
          return `Revisa el precio de ${product.name}.`;
        }
        const totals = lineTotals(unitPriceE4, quantityOf(quantityMilli, product.unit), product.taxRate);
        lines.push({ product, quantityMilli, unitPriceE4, ...totals });
      }
      const totals = saleTotals(lines.map(({ totalCents, taxRate }) => ({ totalCents, taxRate })));
      if (totals.totalCents <= 0) {
        return 'Un apartado no puede ser de $0.00.';
      }
      return { lines, subtotalCents: totals.subtotalCents, taxCents: totals.taxCents, totalCents: totals.totalCents };
    } catch (error) {
      if (error instanceof MoneyError) {
        return 'El importe es demasiado grande para un apartado.';
      }
      throw error;
    }
  }

  #toLayaway(row: LayawayRow): Layaway {
    const expiresOn = row.extended_to ?? row.expires_on;
    const status: LayawayStatus = row.closing_status ?? (expiresOn < this.#today() ? 'expired' : 'open');
    const paidCents = row.paid_cents - row.refunded_cents;
    return {
      id: row.id,
      folio: formatLayawayFolio(row.folio),
      customerId: row.customer_id,
      customerName: row.customer_name,
      totalCents: row.total_cents,
      paidCents,
      balanceCents: status === 'cancelled' ? 0 : row.total_cents - row.paid_cents,
      expiresOn,
      createdAt: row.created_at,
      status,
      saleFolio: row.sale_folio === null ? null : formatFolio(row.sale_folio),
      lines: (this.#lines.all(row.id) as unknown as LineRow[]).map(toLine),
      movements: (this.#movements.all(row.id) as unknown as MovementRow[]).map((movement) => ({
        id: movement.id,
        kind: movement.kind,
        method: movement.method,
        amountCents: movement.amount_cents,
        reference: movement.reference,
        recordedAt: movement.recorded_at,
      })),
    };
  }

  #now(): Date {
    return this.#deps.now?.() ?? new Date();
  }

  #today(): string {
    return localDay(this.#now());
  }
}

interface PricedLine {
  readonly product: CatalogProduct;
  readonly quantityMilli: number;
  readonly unitPriceE4: number;
  readonly subtotalCents: number;
  readonly taxCents: number;
  readonly totalCents: number;
  readonly taxRate: CatalogProduct['taxRate'];
}

interface PricedLayaway {
  readonly lines: readonly PricedLine[];
  readonly subtotalCents: number;
  readonly taxCents: number;
  readonly totalCents: number;
}

function toLine(row: LineRow): LayawayLine {
  return {
    productId: row.product_id,
    productName: row.product_name,
    unit: row.unit,
    quantityMilli: row.quantity_milli,
    unitPriceE4: row.unit_price_e4,
    totalCents: row.total_cents,
  };
}

function pesos(cents: number): string {
  return `$${(cents / 100).toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}
