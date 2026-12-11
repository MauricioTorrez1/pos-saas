import type { StatementSync } from 'node:sqlite';

import {
  DEFAULT_ORDER_REVIEW_SCHEDULE,
  isOrderReviewSchedule,
  normalizeSchedule,
  reviewScopeOn,
  weekdayOf,
  type AnswerReviewRequest,
  type AnswerReviewResult,
  type FinishReviewResult,
  type OrderReviewSchedule,
  type OrderReviewStatus,
  type ReviewAnswer,
  type ReviewDraft,
  type ReviewItem,
  type ReviewMissingItem,
  type ReviewOffer,
  type ReviewScope,
  type ReviewSheet,
  type ReviewSummary,
  type SaveReviewScheduleRequest,
  type SaveReviewScheduleResult,
  type SuggestionBasis,
} from '../../shared/order-review';
import { costWithTaxE6 } from '../../shared/pricing';
import type { ProductDetail } from '../../shared/product-admin';
import type { OwnerRefusalResult, PurchaseOrder } from '../../shared/supplier-order';
import type { AuditLog } from '../audit/audit-log';
import type { AuthService } from '../auth/auth-service';
import { isRefusal, OwnerGate } from '../auth/owner-gate';
import type { LocalStore } from '../local-store/local-store';
import type { ProductReader } from '../products/product-reader';
import { localDayOf } from '../reports/period';
import { compareOffers, suggestedQuantity, type OfferRow, type PurchaseOrderService } from './purchase-order-service';
import type { SupplierService } from './supplier-service';

/** The row of `register_setting` that keeps the schedule. */
const SCHEDULE_SETTING = 'order_review_schedule';
/** The most products one review goes through, so it ends in a sitting. */
export const MAX_REVIEW_ITEMS = 300;
/** A product without levels comes in when it ran out only if it sold in this many days: otherwise it is not carried. */
export const OUT_OF_STOCK_SALES_DAYS = 90;
/** The days of the missing-items log the end of the review reminds of. */
export const MISSING_ITEMS_DAYS = 7;
/** The most missing items the end of the review lists. */
const MISSING_ITEMS_LIMIT = 20;
const MILLI_PER_UNIT = 1000;
const DAY_MS = 86_400_000;

interface CandidateRow {
  readonly product_id: string;
  readonly minimum_milli: number | null;
  readonly reorder_point_milli: number | null;
  readonly maximum_milli: number | null;
}

interface AnswerRow {
  readonly product_id: string;
  readonly decision: 'order' | 'skip';
  readonly supplier_id: string | null;
  readonly quantity_milli: number | null;
  readonly order_id: string | null;
}

/** Who answers, kept by the service between the checks and the writes. */
type Answerer = NonNullable<ReturnType<AuthService['currentUser']>>;

/**
 * The order-day review of the register (E1-70, ADR 0104). It keeps the schedule the owner set, works out which products a
 * review goes through (those at or below their reorder level of F2-12, and the ones without levels that ran out but still
 * sell), remembers the answers of each day, and puts every «Sí, pedir» on the draft order of its supplier through
 * «Pedir más», so the drafts follow the same rules as everywhere else: the owner PIN for a cashier, the audit, the folio.
 */
export class OrderReviewService {
  readonly #store: LocalStore;
  readonly #tenantId: string;
  readonly #auth: Pick<AuthService, 'currentUser' | 'authorizeWithOwnerPin'>;
  readonly #audit: Pick<AuditLog, 'record'>;
  readonly #gate: OwnerGate;
  readonly #orders: Pick<PurchaseOrderService, 'orderMore' | 'get' | 'save'>;
  readonly #suppliers: Pick<SupplierService, 'find'>;
  readonly #reader: ProductReader;
  readonly #now: () => number;
  readonly #readSetting: StatementSync;
  readonly #writeSetting: StatementSync;
  readonly #candidates: StatementSync;
  readonly #offersOf: StatementSync;
  readonly #lastSale: StatementSync;
  readonly #lastOrdered: StatementSync;
  readonly #answersOf: StatementSync;
  readonly #answerOf: StatementSync;
  readonly #upsertAnswer: StatementSync;
  readonly #dayFinished: StatementSync;
  readonly #finishDay: StatementSync;
  readonly #missingItems: StatementSync;

  /**
   * @param store the open local database
   * @param tenantId the business
   * @param auth who is signed in, and who can approve with a PIN
   * @param audit the audit log
   * @param orders the purchase order, whose drafts the answers fill
   * @param suppliers reads the suppliers
   * @param reader reads the products whole, with their stock and cost
   * @param now the present moment in milliseconds; tests move it to another day
   */
  constructor(
    store: LocalStore,
    tenantId: string,
    auth: Pick<AuthService, 'currentUser' | 'authorizeWithOwnerPin'>,
    audit: Pick<AuditLog, 'record'>,
    orders: Pick<PurchaseOrderService, 'orderMore' | 'get' | 'save'>,
    suppliers: Pick<SupplierService, 'find'>,
    reader: ProductReader,
    now: () => number = () => Date.now(),
  ) {
    this.#store = store;
    this.#tenantId = tenantId;
    this.#auth = auth;
    this.#audit = audit;
    this.#gate = new OwnerGate(auth, audit);
    this.#orders = orders;
    this.#suppliers = suppliers;
    this.#reader = reader;
    this.#now = now;
    this.#readSetting = store.prepare('SELECT value FROM register_setting WHERE tenant_id = ? AND name = ?');
    this.#writeSetting = store.prepare(`
      INSERT INTO register_setting (tenant_id, name, value) VALUES (?, ?, ?)
      ON CONFLICT (tenant_id, name) DO UPDATE SET value = excluded.value
    `);
    // The stock is the sum of the ledger, never a stored number. A product with levels comes in at or below its reorder
    // point (the minimum when it has none); one without levels only when it ran out and sold lately, or every product
    // never counted would be in.
    this.#candidates = store.prepare(`
      SELECT product.id AS product_id, level.minimum_milli, level.reorder_point_milli, level.maximum_milli
      FROM product
      LEFT JOIN product_reorder_level AS level ON level.tenant_id = product.tenant_id AND level.product_id = product.id
      WHERE product.tenant_id = ? AND product.is_active = 1 AND (
        (level.product_id IS NOT NULL
          AND (SELECT coalesce(sum(quantity_milli), 0) FROM stock_movement WHERE tenant_id = product.tenant_id AND product_id = product.id)
            <= coalesce(level.reorder_point_milli, level.minimum_milli))
        OR (level.product_id IS NULL
          AND (SELECT coalesce(sum(quantity_milli), 0) FROM stock_movement WHERE tenant_id = product.tenant_id AND product_id = product.id) <= 0
          AND EXISTS (SELECT 1 FROM stock_movement WHERE tenant_id = product.tenant_id AND product_id = product.id AND type = 'sale' AND occurred_at >= ?))
      )
      ORDER BY product.name COLLATE NOCASE
      LIMIT ${MAX_REVIEW_ITEMS}
    `);
    this.#offersOf = store.prepare(`
      SELECT code.product_id, code.supplier_id, code.supplier_code, code.list_cost_e6, supplier.name AS supplier_name
      FROM supplier_product_code AS code JOIN supplier ON supplier.id = code.supplier_id AND supplier.is_active = 1
      WHERE code.tenant_id = ? AND code.product_id = ?
    `);
    this.#lastSale = store.prepare("SELECT max(occurred_at) AS at FROM stock_movement WHERE tenant_id = ? AND product_id = ? AND type = 'sale'");
    this.#lastOrdered = store.prepare(`
      SELECT line.quantity_milli FROM purchase_order_line AS line JOIN purchase_order ON purchase_order.id = line.order_id
      WHERE purchase_order.tenant_id = ? AND line.product_id = ? AND purchase_order.status = 'sent'
      ORDER BY purchase_order.sent_at DESC, purchase_order.folio DESC LIMIT 1
    `);
    this.#answersOf = store.prepare(`
      SELECT product_id, decision, supplier_id, quantity_milli, order_id FROM order_review_answer WHERE tenant_id = ? AND review_day = ?
    `);
    this.#answerOf = store.prepare(`
      SELECT product_id, decision, supplier_id, quantity_milli, order_id FROM order_review_answer
      WHERE tenant_id = ? AND review_day = ? AND product_id = ?
    `);
    this.#upsertAnswer = store.prepare(`
      INSERT INTO order_review_answer (tenant_id, review_day, product_id, decision, supplier_id, quantity_milli, order_id, answered_by, answered_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (tenant_id, review_day, product_id) DO UPDATE SET decision = excluded.decision, supplier_id = excluded.supplier_id,
        quantity_milli = excluded.quantity_milli, order_id = excluded.order_id, answered_by = excluded.answered_by, answered_at = excluded.answered_at
    `);
    this.#dayFinished = store.prepare('SELECT 1 AS found FROM order_review_day WHERE tenant_id = ? AND review_day = ?');
    this.#finishDay = store.prepare(`
      INSERT INTO order_review_day (tenant_id, review_day, finished_by, finished_at) VALUES (?, ?, ?, ?)
      ON CONFLICT (tenant_id, review_day) DO UPDATE SET finished_by = excluded.finished_by, finished_at = excluded.finished_at
    `);
    this.#missingItems = store.prepare(`
      SELECT request.item_key,
        (SELECT description FROM missing_item_request AS latest WHERE latest.tenant_id = request.tenant_id AND latest.item_key = request.item_key
          ORDER BY latest.recorded_at DESC LIMIT 1) AS description,
        count(*) AS times_asked, max(request.recorded_at) AS last_asked_at
      FROM missing_item_request AS request
      LEFT JOIN missing_item_status AS status ON status.tenant_id = request.tenant_id AND status.item_key = request.item_key
      WHERE request.tenant_id = ? AND request.recorded_at >= ? AND status.item_key IS NULL
      GROUP BY request.item_key
      ORDER BY times_asked DESC, last_asked_at DESC
      LIMIT ${MISSING_ITEMS_LIMIT}
    `);
  }

  /**
   * The schedule the owner saved. A value this version does not understand reads as the default, which never asks, because
   * a bad setting must not stop the register.
   *
   * @returns the schedule
   */
  schedule(): OrderReviewSchedule {
    const row = this.#readSetting.get(this.#tenantId, SCHEDULE_SETTING) as unknown as { value: string } | undefined;
    if (row === undefined) {
      return DEFAULT_ORDER_REVIEW_SCHEDULE;
    }
    try {
      const saved: unknown = JSON.parse(row.value);
      return isOrderReviewSchedule(saved) ? normalizeSchedule(saved) : DEFAULT_ORDER_REVIEW_SCHEDULE;
    } catch {
      return DEFAULT_ORDER_REVIEW_SCHEDULE;
    }
  }

  /**
   * Saves when the review is asked and whom. Only an owner changes it, or a cashier with the PIN of one; it is audited.
   *
   * @param request the schedule and the PIN of an owner when a cashier asks
   * @returns `saved`, `unchanged`, or why nothing was written
   * @throws Error if nobody is signed in
   * @throws RangeError if the schedule is not well formed or names a supplier that does not exist
   */
  saveSchedule(request: SaveReviewScheduleRequest): SaveReviewScheduleResult {
    const user = this.#auth.currentUser();
    if (user === null) {
      throw new Error('Saving the order-day schedule needs a person signed in');
    }
    if (!isOrderReviewSchedule(request.schedule)) {
      throw new RangeError('The order-day schedule is not well formed');
    }
    const schedule = normalizeSchedule(request.schedule);
    for (const entry of schedule.supplierDays) {
      if (this.#suppliers.find(entry.supplierId) === null) {
        throw new RangeError('A supplier of the schedule does not exist');
      }
    }
    const previous = this.schedule();
    if (JSON.stringify(previous) === JSON.stringify(schedule)) {
      return { status: 'unchanged', schedule };
    }
    const approval = this.#gate.authorize({
      user,
      ownerPin: request.ownerPin,
      deniedAction: 'order_review.schedule_denied',
      entity: 'register_setting',
      entityId: SCHEDULE_SETTING,
      deniedDetail: 'tried to change the order-day schedule',
    });
    if (isRefusal(approval)) {
      return approval;
    }
    this.#store.transaction(() => {
      this.#writeSetting.run(this.#tenantId, SCHEDULE_SETTING, JSON.stringify(schedule));
      this.#audit.record({
        userId: user.id,
        action: 'order_review.schedule_set',
        entity: 'register_setting',
        entityId: SCHEDULE_SETTING,
        detail: `${JSON.stringify(previous)} -> ${JSON.stringify(schedule)}; approved by ${approval.ownerId}`,
      });
    });
    return { status: 'saved', schedule };
  }

  /**
   * How today's review stands, for the register to decide whether to offer it.
   *
   * @returns today, its scope, whether it was finished, and how many products are left and answered
   */
  status(): OrderReviewStatus {
    const day = this.#today();
    const weekday = weekdayOf(day);
    const schedule = this.schedule();
    const scope = reviewScopeOn(schedule, weekday);
    const answers = this.#answers(day);
    const items = scope === null ? [] : this.#itemIds(scope);
    const answeredCount = items.filter((productId) => answers.has(productId)).length;
    return {
      day,
      weekday,
      schedule,
      scope,
      finished: this.#dayFinished.get(this.#tenantId, day) !== undefined,
      pendingCount: items.length - answeredCount,
      answeredCount,
    };
  }

  /**
   * The products today's review goes through, by name, each with what was answered today. On a day that is not a review day
   * (the owner opened it by hand) it goes through every low product.
   *
   * @returns today, the scope, the products and the recent missing items
   */
  sheet(): ReviewSheet {
    const day = this.#today();
    const scope = reviewScopeOn(this.schedule(), weekdayOf(day)) ?? { kind: 'all' };
    const answers = this.#answers(day);
    const items: ReviewItem[] = [];
    for (const row of this.#candidateRows()) {
      const item = this.#item(row, scope, answers.get(row.product_id) ?? null);
      if (item !== null) {
        items.push(item);
      }
    }
    return { day, scope, items, missingItems: this.#recentMissingItems() };
  }

  /**
   * Records what the person answered for a product. «Sí» puts it on the newest draft of the chosen supplier with the chosen
   * quantity (a new draft when the supplier has none); answering again changes it: another quantity replaces the line,
   * another supplier or «No» takes it off the draft it was put on, while that order is still a draft.
   *
   * @param request the day on screen, the product, the answer and the PIN of an owner when a cashier asks
   * @returns how it ended
   * @throws Error if nobody is signed in
   * @throws RangeError if «Sí» comes without a supplier or a valid quantity
   */
  answer(request: AnswerReviewRequest): AnswerReviewResult {
    const user = this.#auth.currentUser();
    if (user === null) {
      throw new Error('Answering the order-day review needs a person signed in');
    }
    const day = this.#today();
    if (request.day !== day) {
      return { status: 'day_changed', day };
    }
    if (this.#reader.detail(request.productId) === null) {
      return { status: 'product_not_found' };
    }
    const previous = (this.#answerOf.get(this.#tenantId, day, request.productId) as unknown as AnswerRow | undefined) ?? null;
    return request.decision === 'order' ? this.#order(request, previous, user) : this.#skip(request, previous, user);
  }

  /**
   * Ends today's review: the register does not offer it again today. It says what was ordered and from whom, so the
   * drafts can be reviewed and sent.
   *
   * @param day the day of the review on screen
   * @returns the summary, or `day_changed` when the screen is from another day
   * @throws Error if nobody is signed in
   */
  finish(day: string): FinishReviewResult {
    const user = this.#auth.currentUser();
    if (user === null) {
      throw new Error('Finishing the order-day review needs a person signed in');
    }
    const today = this.#today();
    if (day !== today) {
      return { status: 'day_changed', day: today };
    }
    this.#store.transaction(() => {
      this.#finishDay.run(this.#tenantId, day, user.id, new Date(this.#now()).toISOString());
    });
    return { status: 'finished', summary: this.summary(day) };
  }

  /**
   * What a day's review ordered, by draft, and how many products were left without an answer.
   *
   * @param day the day of the review
   * @returns the summary
   */
  summary(day: string): ReviewSummary {
    const answers = [...this.#answers(day).values()];
    const scope = reviewScopeOn(this.schedule(), weekdayOf(day)) ?? { kind: 'all' };
    const itemIds = this.#itemIds(scope);
    const answered = new Set(answers.map((answer) => answer.product_id));
    const byOrder = new Map<string, number>();
    for (const answer of answers) {
      if (answer.decision === 'order' && answer.order_id !== null) {
        byOrder.set(answer.order_id, (byOrder.get(answer.order_id) ?? 0) + 1);
      }
    }
    const drafts: ReviewDraft[] = [];
    for (const [orderId, addedToday] of byOrder) {
      const order = this.#orders.get(orderId);
      if (order !== null) {
        drafts.push({
          orderId,
          folio: order.folio,
          supplierName: order.supplierName,
          addedToday,
          lineCount: order.lines.length,
          totalCents: order.totalCents,
          isDraft: order.status === 'draft',
        });
      }
    }
    drafts.sort((left, right) => left.supplierName.localeCompare(right.supplierName, 'es', { sensitivity: 'base' }));
    return {
      day,
      ordered: answers.filter((answer) => answer.decision === 'order').length,
      skipped: answers.filter((answer) => answer.decision === 'skip').length,
      unanswered: itemIds.filter((productId) => !answered.has(productId)).length,
      drafts,
    };
  }

  #order(request: AnswerReviewRequest, previous: AnswerRow | null, user: Answerer): AnswerReviewResult {
    if (request.supplierId === null || request.quantityMilli === null) {
      throw new RangeError('Ordering a product needs a supplier and a quantity');
    }
    const supplier = this.#suppliers.find(request.supplierId);
    if (supplier === null || !supplier.isActive) {
      return { status: 'supplier_not_found' };
    }
    const added = this.#orders.orderMore({
      productId: request.productId,
      supplierId: supplier.id,
      quantityMilli: request.quantityMilli,
      ...(request.ownerPin === undefined ? {} : { ownerPin: request.ownerPin }),
    });
    switch (added.status) {
      case 'added':
        break;
      case 'full':
      case 'supplier_not_found':
        return { status: added.status };
      case 'product_not_found':
        return { status: 'product_not_found' };
      case 'stale':
      case 'not_found':
      case 'already_in_order':
        return { status: 'stale' };
      default:
        return added;
    }
    if (previous?.decision === 'order' && previous.order_id !== null && previous.order_id !== added.order.id) {
      // The product moved to another supplier: the draft it was on loses it. The approval was just given for the new one.
      const removed = this.#removeFromDraft(previous.order_id, request.productId, request.ownerPin);
      if (removed !== null) {
        return removed;
      }
    }
    const answer: ReviewAnswer = { decision: 'order', supplierId: supplier.id, quantityMilli: added.quantityMilli, orderId: added.order.id, folio: added.order.folio };
    this.#remember(request.day, request.productId, answer, user.id);
    return { status: 'ordered', answer, supplierName: supplier.name };
  }

  #skip(request: AnswerReviewRequest, previous: AnswerRow | null, user: Answerer): AnswerReviewResult {
    if (previous?.decision === 'order' && previous.order_id !== null) {
      const removed = this.#removeFromDraft(previous.order_id, request.productId, request.ownerPin);
      if (removed !== null) {
        return removed;
      }
    }
    const answer: ReviewAnswer = { decision: 'skip', supplierId: null, quantityMilli: null, orderId: null, folio: null };
    this.#remember(request.day, request.productId, answer, user.id);
    return { status: 'skipped', answer };
  }

  /** Takes a product off a draft. A sent or discarded order, or one that no longer has it, is left as it is. */
  #removeFromDraft(orderId: string, productId: string, ownerPin: string | undefined): AnswerReviewResult | null {
    const order: PurchaseOrder | null = this.#orders.get(orderId);
    if (order === null || order.status !== 'draft' || !order.lines.some((line) => line.productId === productId)) {
      return null;
    }
    const result = this.#orders.save({
      orderId: order.id,
      expectedRevision: order.revision,
      supplierId: order.supplierId,
      notes: order.notes,
      lines: order.lines
        .filter((line) => line.productId !== productId)
        .map((line) => ({ productId: line.productId, supplierCode: line.supplierCode, quantityMilli: line.quantityMilli, unitCostE6: line.unitCostE6 })),
      ...(ownerPin === undefined ? {} : { ownerPin }),
    });
    if (result.status === 'saved') {
      return null;
    }
    if (result.status === 'authorization_required' || result.status === 'wrong_pin' || result.status === 'locked') {
      return result as OwnerRefusalResult;
    }
    return { status: 'stale' };
  }

  #remember(day: string, productId: string, answer: ReviewAnswer, userId: string): void {
    this.#store.transaction(() => {
      this.#upsertAnswer.run(this.#tenantId, day, productId, answer.decision, answer.supplierId, answer.quantityMilli, answer.orderId, userId, new Date(this.#now()).toISOString());
    });
  }

  #today(): string {
    return localDayOf(this.#now());
  }

  #answers(day: string): Map<string, AnswerRow> {
    return new Map((this.#answersOf.all(this.#tenantId, day) as unknown as AnswerRow[]).map((row) => [row.product_id, row]));
  }

  #candidateRows(): CandidateRow[] {
    const since = new Date(this.#now() - OUT_OF_STOCK_SALES_DAYS * DAY_MS).toISOString();
    return this.#candidates.all(this.#tenantId, since) as unknown as CandidateRow[];
  }

  /** The products of a scope, cheaply, for the counts of the status. */
  #itemIds(scope: ReviewScope): string[] {
    const rows = this.#candidateRows();
    if (scope.kind === 'all') {
      return rows.map((row) => row.product_id);
    }
    const chosen = new Set(scope.supplierIds);
    return rows.filter((row) => this.#offers(row.product_id).some((offer) => chosen.has(offer.supplier_id))).map((row) => row.product_id);
  }

  /** The active suppliers with codes for a product, one row per supplier, the main one first. */
  #offers(productId: string): OfferRow[] {
    const rows = (this.#offersOf.all(this.#tenantId, productId) as unknown as OfferRow[]).sort(compareOffers);
    const seen = new Set<string>();
    return rows.filter((row) => !seen.has(row.supplier_id) && seen.add(row.supplier_id) !== undefined);
  }

  #item(row: CandidateRow, scope: ReviewScope, answer: AnswerRow | null): ReviewItem | null {
    const product = this.#reader.detail(row.product_id);
    if (product === null) {
      return null;
    }
    let offers = this.#offers(product.id);
    if (scope.kind === 'suppliers') {
      const chosen = new Set(scope.supplierIds);
      if (!offers.some((offer) => chosen.has(offer.supplier_id))) {
        return null;
      }
      // On the day of a supplier, that supplier is the one offered first.
      offers = [...offers.filter((offer) => chosen.has(offer.supplier_id)), ...offers.filter((offer) => !chosen.has(offer.supplier_id))];
    }
    const { suggestedMilli, suggestionBasis } = this.#suggestion(product, row);
    return {
      productId: product.id,
      name: product.name,
      unit: product.unit,
      stockMilli: product.stockMilli,
      minimumMilli: row.minimum_milli,
      reorderPointMilli: row.reorder_point_milli,
      maximumMilli: row.maximum_milli,
      reason: row.minimum_milli === null ? 'out_of_stock' : 'low',
      suggestedMilli,
      suggestionBasis,
      offers: offers.map((offer): ReviewOffer => ({
        supplierId: offer.supplier_id,
        supplierName: offer.supplier_name,
        supplierCode: offer.supplier_code,
        listCostE6: offer.list_cost_e6,
        costWithVatE6: offer.list_cost_e6 === null ? null : costWithTaxE6(offer.list_cost_e6, product.taxRate),
      })),
      productCostWithVatE6: product.effectiveCostE6 === null ? null : costWithTaxE6(product.effectiveCostE6, product.taxRate),
      lastSoldAt: (this.#lastSale.get(this.#tenantId, product.id) as unknown as { at: string | null }).at,
      answer: answer === null ? null : this.#answerOfRow(answer),
    };
  }

  /**
   * How much to suggest: up to the maximum when there is one; else what was ordered the last time; else twice the reorder
   * level; else one unit. It is a suggestion the person can change.
   */
  #suggestion(product: ProductDetail, row: CandidateRow): { suggestedMilli: number; suggestionBasis: SuggestionBasis } {
    const fromLevel = suggestedQuantity(product.stockMilli, row.minimum_milli, row.maximum_milli, row.reorder_point_milli);
    if (row.maximum_milli !== null && fromLevel !== null && fromLevel > 0) {
      return { suggestedMilli: fromLevel, suggestionBasis: 'to_maximum' };
    }
    const last = this.#lastOrdered.get(this.#tenantId, product.id) as unknown as { quantity_milli: number } | undefined;
    if (last !== undefined) {
      return { suggestedMilli: last.quantity_milli, suggestionBasis: 'last_order' };
    }
    if (fromLevel !== null && fromLevel > 0) {
      return { suggestedMilli: fromLevel, suggestionBasis: 'to_double_minimum' };
    }
    return { suggestedMilli: MILLI_PER_UNIT, suggestionBasis: 'one_unit' };
  }

  #answerOfRow(row: AnswerRow): ReviewAnswer {
    const order = row.order_id === null ? null : this.#orders.get(row.order_id);
    return { decision: row.decision, supplierId: row.supplier_id, quantityMilli: row.quantity_milli, orderId: row.order_id, folio: order?.folio ?? null };
  }

  #recentMissingItems(): ReviewMissingItem[] {
    const since = new Date(this.#now() - MISSING_ITEMS_DAYS * DAY_MS).toISOString();
    return (this.#missingItems.all(this.#tenantId, since) as unknown as { description: string; times_asked: number; last_asked_at: string }[]).map((row) => ({
      description: row.description,
      timesAsked: row.times_asked,
      lastAskedAt: row.last_asked_at,
    }));
  }
}
