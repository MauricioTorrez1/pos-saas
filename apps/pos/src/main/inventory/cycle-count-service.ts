import type { StatementSync } from 'node:sqlite';

import {
  ABC_WINDOW_DAYS,
  formatCountFolio,
  MAX_COUNT_PRODUCTS,
  type ApproveCountResult,
  type ChooseProductsRequest,
  type CloseCountRequest,
  type CountReview,
  type CountReviewLine,
  type CountSelection,
  type CountSheet,
  type DiscardCountResult,
  type LevelSheetLine,
  type OpenCount,
  type SaveCountRequest,
  type SaveCountResult,
  type StartCountResult,
} from '../../shared/cycle-count';
import { MISC_PRODUCT_ID } from '../../shared/miscellaneous';
import { orderLineCents } from '../../shared/supplier-order';
import type { AuditLog } from '../audit/audit-log';
import type { AuthService } from '../auth/auth-service';
import { isRefusal, OwnerGate } from '../auth/owner-gate';
import type { LocalStore } from '../local-store/local-store';
import type { ProductCatalog } from '../local-store/product-catalog';
import type { ProductReader } from '../products/product-reader';
import { SyncOutbox } from '../sync/sync-outbox';
import { uuidV7 } from '../uuid-v7';
import type { StockStore } from './stock-store';

const DAY_MS = 86_400_000;
/** The share of the sales, in percent, that the products of class A make together. */
const CLASS_A_SHARE_PERCENT = 80;
/** The most products a whole count can take, in thousandths, so a typo of a few zeros is caught. */
const MAX_COUNTED_MILLI = 100_000_000;

interface CountRow {
  readonly id: string;
  readonly folio: number;
  readonly started_at: string;
  readonly closed: number;
}

interface LineRow {
  readonly line_number: number;
  readonly product_id: string;
  readonly expected_milli: number;
  readonly counted_milli: number | null;
}

/**
 * The cycle counts (F2-16, ADR 0096): a few products at a time, chosen by text, by class A of sales, at random or because
 * they are low. The register keeps what the ledger had when the count started and never shows it while counting (a blind
 * count). The owner reviews the differences and approves them, and each one becomes an adjustment of the ledger with the
 * reason "Conteo cíclico CC-0001", which travels as `stock.adjusted` like any other. It works with no internet.
 */
export class CycleCountService {
  readonly #store: LocalStore;
  readonly #tenantId: string;
  readonly #auth: Pick<AuthService, 'currentUser' | 'authorizeWithOwnerPin'>;
  readonly #audit: Pick<AuditLog, 'record'>;
  readonly #gate: OwnerGate;
  readonly #stock: StockStore;
  readonly #catalog: ProductCatalog;
  readonly #reader: ProductReader;
  readonly #outbox: SyncOutbox;
  readonly #now: () => Date;
  readonly #soldValueSince: StatementSync;
  readonly #soldMilliSince: StatementSync;
  readonly #randomProducts: StatementSync;
  readonly #lowProducts: StatementSync;
  readonly #nextFolio: StatementSync;
  readonly #insertCount: StatementSync;
  readonly #insertLine: StatementSync;
  readonly #countOf: StatementSync;
  readonly #linesOf: StatementSync;
  readonly #openCounts: StatementSync;
  readonly #saveLine: StatementSync;
  readonly #movedSince: StatementSync;
  readonly #insertClose: StatementSync;
  readonly #firstBarcode: StatementSync;
  readonly #levelOf: StatementSync;

  /**
   * @param store the open local database
   * @param tenantId the business
   * @param auth who is signed in, and who can approve with a PIN
   * @param audit the audit log
   * @param stock the ledger
   * @param catalog finds products by name and code
   * @param reader reads a product with its stock and cost
   * @param now the clock, so a test can move time
   */
  constructor(
    store: LocalStore,
    tenantId: string,
    auth: Pick<AuthService, 'currentUser' | 'authorizeWithOwnerPin'>,
    audit: Pick<AuditLog, 'record'>,
    stock: StockStore,
    catalog: ProductCatalog,
    reader: ProductReader,
    now: () => Date = () => new Date(),
  ) {
    this.#store = store;
    this.#tenantId = tenantId;
    this.#auth = auth;
    this.#audit = audit;
    this.#gate = new OwnerGate(auth, audit);
    this.#stock = stock;
    this.#catalog = catalog;
    this.#reader = reader;
    this.#outbox = new SyncOutbox(store, tenantId);
    this.#now = now;
    this.#soldValueSince = store.prepare(`
      SELECT line.product_id, sum(line.line_total_cents) AS sold_cents
      FROM sale_line AS line JOIN sale ON sale.id = line.sale_id
      WHERE sale.tenant_id = ? AND sale.status = 'completed' AND sale.occurred_at >= ?
      GROUP BY line.product_id
      ORDER BY sold_cents DESC, line.product_id
    `);
    this.#soldMilliSince = store.prepare(`
      SELECT -coalesce(sum(quantity_milli), 0) AS sold_milli FROM stock_movement
      WHERE tenant_id = ? AND product_id = ? AND type IN ('sale', 'return') AND occurred_at >= ?
    `);
    this.#randomProducts = store.prepare('SELECT id FROM product WHERE tenant_id = ? AND is_active = 1 AND id != ? ORDER BY random() LIMIT ?');
    this.#lowProducts = store.prepare(`
      SELECT level.product_id FROM product_reorder_level AS level JOIN product ON product.id = level.product_id AND product.is_active = 1
      WHERE level.tenant_id = ?
        AND (SELECT coalesce(sum(quantity_milli), 0) FROM stock_movement WHERE tenant_id = level.tenant_id AND product_id = level.product_id)
          <= coalesce(level.reorder_point_milli, level.minimum_milli)
      ORDER BY product.name COLLATE NOCASE
      LIMIT ?
    `);
    this.#nextFolio = store.prepare('SELECT coalesce(max(folio), 0) + 1 AS folio FROM cycle_count WHERE tenant_id = ?');
    this.#insertCount = store.prepare('INSERT INTO cycle_count (id, tenant_id, folio, selection, criteria, started_by, started_at) VALUES (?, ?, ?, ?, ?, ?, ?)');
    this.#insertLine = store.prepare('INSERT INTO cycle_count_line (count_id, line_number, product_id, expected_milli) VALUES (?, ?, ?, ?)');
    this.#countOf = store.prepare(`
      SELECT id, folio, started_at, EXISTS (SELECT 1 FROM cycle_count_close WHERE count_id = cycle_count.id) AS closed
      FROM cycle_count WHERE tenant_id = ? AND id = ?
    `);
    this.#linesOf = store.prepare('SELECT line_number, product_id, expected_milli, counted_milli FROM cycle_count_line WHERE count_id = ? ORDER BY line_number');
    this.#openCounts = store.prepare(`
      SELECT cc.id, cc.folio, cc.selection, cc.criteria, cc.started_at,
        (SELECT count(*) FROM cycle_count_line WHERE count_id = cc.id) AS line_count,
        (SELECT count(*) FROM cycle_count_line WHERE count_id = cc.id AND counted_milli IS NOT NULL) AS counted_lines
      FROM cycle_count AS cc
      WHERE cc.tenant_id = ? AND NOT EXISTS (SELECT 1 FROM cycle_count_close WHERE count_id = cc.id)
      ORDER BY cc.folio DESC
    `);
    this.#saveLine = store.prepare('UPDATE cycle_count_line SET counted_milli = ?, counted_at = ? WHERE count_id = ? AND line_number = ?');
    this.#movedSince = store.prepare('SELECT 1 FROM stock_movement WHERE tenant_id = ? AND product_id = ? AND occurred_at > ? LIMIT 1');
    this.#insertClose = store.prepare(
      'INSERT INTO cycle_count_close (count_id, tenant_id, outcome, adjusted_lines, closed_by, authorized_by, closed_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    );
    this.#firstBarcode = store.prepare('SELECT code FROM product_barcode WHERE tenant_id = ? AND product_id = ? ORDER BY code LIMIT 1');
    this.#levelOf = store.prepare('SELECT minimum_milli, reorder_point_milli, maximum_milli FROM product_reorder_level WHERE tenant_id = ? AND product_id = ?');
  }

  /**
   * Chooses the products of a count or of the sheet of levels.
   *
   * @param request how to choose them and how many
   * @returns the ids of the products, at most `size`
   * @throws RangeError if the size is out of 1 to 100 or a search has no text
   */
  chooseProducts(request: ChooseProductsRequest): string[] {
    if (!Number.isSafeInteger(request.size) || request.size < 1 || request.size > MAX_COUNT_PRODUCTS) {
      throw new RangeError(`A count takes from 1 to ${MAX_COUNT_PRODUCTS} products`);
    }
    switch (request.selection) {
      case 'search':
        return this.#search(request.text ?? '', request.size);
      case 'abc':
        return this.#classA(request.size);
      case 'random':
        return (this.#randomProducts.all(this.#tenantId, MISC_PRODUCT_ID, request.size) as unknown as { id: string }[]).map((row) => row.id);
      case 'low_stock':
        return (this.#lowProducts.all(this.#tenantId, request.size) as unknown as { product_id: string }[]).map((row) => row.product_id);
    }
  }

  /**
   * Starts a count: it keeps what the ledger has of each chosen product right now.
   *
   * @param request how to choose the products and how many
   * @returns the sheet to count with, without the expected quantities
   * @throws Error if nobody is signed in
   */
  start(request: ChooseProductsRequest): StartCountResult {
    const user = this.#requireUser();
    const productIds = this.chooseProducts(request);
    if (productIds.length === 0) {
      return { status: 'no_products' };
    }
    const id = uuidV7();
    const startedAt = this.#now().toISOString();
    const criteria = request.selection === 'search' ? (request.text?.trim() ?? null) : request.selection === 'random' ? String(request.size) : null;
    this.#store.transaction(() => {
      const { folio } = this.#nextFolio.get(this.#tenantId) as unknown as { folio: number };
      this.#insertCount.run(id, this.#tenantId, folio, request.selection, criteria === '' ? null : criteria, user.id, startedAt);
      productIds.forEach((productId, index) => this.#insertLine.run(id, index + 1, productId, this.#stock.levelOf(productId)));
      this.#audit.record({ userId: user.id, action: 'cycle_count.start', entity: 'cycle_count', entityId: id, detail: `${formatCountFolio(folio)} of ${productIds.length} products by ${request.selection}` });
    });
    return { status: 'started', sheet: this.sheet(id)! };
  }

  /** @returns the counts that are not closed, newest first */
  listOpen(): OpenCount[] {
    return (
      this.#openCounts.all(this.#tenantId) as unknown as {
        id: string;
        folio: number;
        selection: CountSelection;
        criteria: string | null;
        started_at: string;
        line_count: number;
        counted_lines: number;
      }[]
    ).map((row) => ({
      id: row.id,
      folio: row.folio,
      selection: row.selection,
      criteria: row.criteria,
      startedAt: row.started_at,
      lineCount: row.line_count,
      countedLines: row.counted_lines,
    }));
  }

  /**
   * The sheet of an open count, without what the ledger had: the person counts blind.
   *
   * @param countId the count
   * @returns the sheet, or null if there is no open count with that id
   */
  sheet(countId: string): CountSheet | null {
    const count = this.#count(countId);
    if (count === null || count.closed === 1) {
      return null;
    }
    return {
      id: count.id,
      folio: count.folio,
      startedAt: count.started_at,
      lines: this.#lines(countId).flatMap((line) => {
        const product = this.#reader.detail(line.product_id);
        if (product === null) {
          return [];
        }
        const barcode = this.#firstBarcode.get(this.#tenantId, line.product_id) as unknown as { code: string } | undefined;
        return [{ lineNumber: line.line_number, productId: line.product_id, name: product.name, unit: product.unit, barcode: barcode?.code ?? null, countedMilli: line.counted_milli }];
      }),
    };
  }

  /**
   * Saves what was counted and gives the review. The count stays open: it can be typed again until it is approved.
   *
   * @param request the count and what was counted of each line
   * @returns the review with the differences
   * @throws Error if nobody is signed in
   * @throws RangeError if a quantity is not a whole number of thousandths from 0, or a line is not of the count
   */
  save(request: SaveCountRequest): SaveCountResult {
    this.#requireUser();
    const count = this.#count(request.countId);
    if (count === null) {
      return { status: 'not_found' };
    }
    if (count.closed === 1) {
      return { status: 'closed' };
    }
    const known = new Set(this.#lines(request.countId).map((line) => line.line_number));
    for (const line of request.lines) {
      if (!known.has(line.lineNumber)) {
        throw new RangeError(`Line ${line.lineNumber} is not of the count`);
      }
      if (line.countedMilli !== null && (!Number.isSafeInteger(line.countedMilli) || line.countedMilli < 0 || line.countedMilli > MAX_COUNTED_MILLI)) {
        throw new RangeError('A counted quantity is whole thousandths from zero');
      }
    }
    const countedAt = this.#now().toISOString();
    this.#store.transaction(() => {
      for (const line of request.lines) {
        this.#saveLine.run(line.countedMilli, line.countedMilli === null ? null : countedAt, request.countId, line.lineNumber);
      }
    });
    return { status: 'saved', review: this.review(request.countId)! };
  }

  /**
   * The differences of a count: what the ledger had when it started against what was counted.
   *
   * @param countId the count
   * @returns the review, or null if there is no such count
   */
  review(countId: string): CountReview | null {
    const count = this.#count(countId);
    if (count === null) {
      return null;
    }
    let netDifferenceCents = 0;
    const lines: CountReviewLine[] = this.#lines(countId).flatMap((line) => {
      const product = this.#reader.detail(line.product_id);
      if (product === null) {
        return [];
      }
      const differenceMilli = line.counted_milli === null ? 0 : line.counted_milli - line.expected_milli;
      const differenceCents = product.effectiveCostE6 === null ? null : Math.sign(differenceMilli) * orderLineCents(product.effectiveCostE6, Math.abs(differenceMilli));
      netDifferenceCents += differenceCents ?? 0;
      return [
        {
          lineNumber: line.line_number,
          productId: line.product_id,
          name: product.name,
          unit: product.unit,
          expectedMilli: line.expected_milli,
          countedMilli: line.counted_milli,
          differenceMilli,
          differenceCents: differenceCents === 0 ? 0 : differenceCents,
          movedSinceStart: this.#movedSince.get(this.#tenantId, line.product_id, count.started_at) !== undefined,
        },
      ];
    });
    return { id: count.id, folio: count.folio, startedAt: count.started_at, lines, netDifferenceCents };
  }

  /**
   * Approves a count: each counted line with a difference becomes an adjustment of the ledger with the reason "Conteo cíclico
   * CC-0001", audited and sent as `stock.adjusted`, and the count is closed, all in one transaction. The owner approves, or a
   * cashier with the PIN of an owner.
   *
   * @param request the count, and the PIN of an owner when a cashier approves
   * @returns how many lines were adjusted, or why nothing was
   * @throws Error if nobody is signed in
   */
  approve(request: CloseCountRequest): ApproveCountResult {
    const user = this.#requireUser();
    const review = this.review(request.countId);
    if (review === null) {
      return { status: 'not_found' };
    }
    if (this.#count(request.countId)?.closed === 1) {
      return { status: 'closed' };
    }
    if (review.lines.every((line) => line.countedMilli === null)) {
      return { status: 'nothing_counted' };
    }
    const folio = formatCountFolio(review.folio);
    const approval = this.#gate.authorize({
      user,
      ownerPin: request.ownerPin,
      deniedAction: 'cycle_count.approve_denied',
      entity: 'cycle_count',
      entityId: review.id,
      deniedDetail: `tried to approve ${folio}`,
    });
    if (isRefusal(approval)) {
      return approval;
    }
    const reason = `Conteo cíclico ${folio}`;
    const differences = review.lines.filter((line) => line.countedMilli !== null && line.differenceMilli !== 0);
    const authorizedBy = approval.ownerId === user.id ? null : approval.ownerId;
    this.#store.transaction(() => {
      for (const line of differences) {
        const movementId = uuidV7();
        this.#stock.postWithinTransaction([{ productId: line.productId, type: 'adjustment', quantityMilli: line.differenceMilli, source: 'adjustment', sourceId: movementId }]);
        this.#audit.record({
          userId: user.id,
          action: 'stock.adjustment',
          entity: 'product',
          entityId: line.productId,
          detail: `${line.differenceMilli} thousandths: ${reason}${authorizedBy === null ? '' : `; approved by ${authorizedBy}`}`,
        });
        this.#outbox.enqueue('stock.adjusted', {
          movementId,
          productId: line.productId,
          movementType: 'adjustment',
          quantityMilli: line.differenceMilli,
          reason,
          userId: user.id,
          ...(authorizedBy === null ? {} : { authorizedBy }),
        });
      }
      this.#insertClose.run(review.id, this.#tenantId, 'approved', differences.length, user.id, approval.ownerId, this.#now().toISOString());
      this.#audit.record({
        userId: user.id,
        action: 'cycle_count.approve',
        entity: 'cycle_count',
        entityId: review.id,
        detail: `${folio}: ${differences.length} adjusted of ${review.lines.length}, ${review.netDifferenceCents} cents; approved by ${approval.ownerId}`,
      });
    });
    return { status: 'approved', adjustedLines: differences.length, netDifferenceCents: review.netDifferenceCents };
  }

  /**
   * Closes a count without touching the stock.
   *
   * @param request the count
   * @returns whether it was discarded
   * @throws Error if nobody is signed in
   */
  discard(request: CloseCountRequest): DiscardCountResult {
    const user = this.#requireUser();
    const count = this.#count(request.countId);
    if (count === null) {
      return { status: 'not_found' };
    }
    if (count.closed === 1) {
      return { status: 'closed' };
    }
    this.#store.transaction(() => {
      this.#insertClose.run(count.id, this.#tenantId, 'discarded', 0, user.id, null, this.#now().toISOString());
      this.#audit.record({ userId: user.id, action: 'cycle_count.discard', entity: 'cycle_count', entityId: count.id, detail: formatCountFolio(count.folio) });
    });
    return { status: 'discarded' };
  }

  /**
   * The sheet of minimums and maximums of the chosen products, with their stock and what they sell per day.
   *
   * @param request how to choose the products and how many
   * @returns one line per product
   */
  levelSheet(request: ChooseProductsRequest): LevelSheetLine[] {
    const since = new Date(this.#now().getTime() - ABC_WINDOW_DAYS * DAY_MS).toISOString();
    return this.chooseProducts(request).flatMap((productId) => {
      const product = this.#reader.detail(productId);
      if (product === null) {
        return [];
      }
      const { sold_milli: soldMilli } = this.#soldMilliSince.get(this.#tenantId, productId, since) as unknown as { sold_milli: number };
      const level = this.#levelOf.get(this.#tenantId, productId) as unknown as { minimum_milli: number; reorder_point_milli: number | null; maximum_milli: number | null } | undefined;
      return [
        {
          productId,
          name: product.name,
          unit: product.unit,
          stockMilli: product.stockMilli,
          dailySalesMilli: Math.max(0, Math.round(soldMilli / ABC_WINDOW_DAYS)),
          minimumMilli: level?.minimum_milli ?? null,
          reorderPointMilli: level?.reorder_point_milli ?? null,
          maximumMilli: level?.maximum_milli ?? null,
        },
      ];
    });
  }

  #search(text: string, size: number): string[] {
    const typed = text.trim();
    if (typed === '') {
      throw new RangeError('A search needs a text');
    }
    const byCode = this.#catalog.findByCode(typed);
    if (byCode !== null) {
      return [byCode.id];
    }
    return this.#catalog
      .search(typed, size)
      .map((product) => product.id)
      .filter((id) => id !== MISC_PRODUCT_ID);
  }

  /** The products that, from the best sold down, make together 80 % of what was sold in the last 90 days. */
  #classA(size: number): string[] {
    const since = new Date(this.#now().getTime() - ABC_WINDOW_DAYS * DAY_MS).toISOString();
    const sold = (this.#soldValueSince.all(this.#tenantId, since) as unknown as { product_id: string; sold_cents: number }[]).filter(
      (row) => row.product_id !== MISC_PRODUCT_ID && this.#reader.detail(row.product_id)?.isActive === true,
    );
    const total = sold.reduce((sum, row) => sum + row.sold_cents, 0);
    const chosen: string[] = [];
    let running = 0;
    for (const row of sold) {
      if (chosen.length >= size || (chosen.length > 0 && running * 100 >= total * CLASS_A_SHARE_PERCENT)) {
        break;
      }
      chosen.push(row.product_id);
      running += row.sold_cents;
    }
    return chosen;
  }

  #requireUser(): NonNullable<ReturnType<AuthService['currentUser']>> {
    const user = this.#auth.currentUser();
    if (user === null) {
      throw new Error('A cycle count needs a person signed in');
    }
    return user;
  }

  #count(countId: string): CountRow | null {
    return (this.#countOf.get(this.#tenantId, countId) as unknown as CountRow | undefined) ?? null;
  }

  #lines(countId: string): LineRow[] {
    return this.#linesOf.all(countId) as unknown as LineRow[];
  }
}
