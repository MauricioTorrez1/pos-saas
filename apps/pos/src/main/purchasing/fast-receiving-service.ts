import type { StatementSync } from 'node:sqlite';

import {
  NO_PROGRESS,
  type FinishedReceipt,
  type FinishReceivingRequest,
  type FinishReceivingResult,
  type LinkReceivingCodeRequest,
  type LinkReceivingCodeResult,
  type LookupReceivingRequest,
  type LookupReceivingResult,
  type OpenOrderSummary,
  type ReceivingDraft,
  type ReceivingDraftContent,
  type ReceivingDraftSummary,
  type ReceivingLine,
  type ReceivingProduct,
  type ReceivingProgress,
  type SaveReceivingDraftRequest,
  type SaveReceivingDraftResult,
  type StartReceivingRequest,
  type StartReceivingResult,
  orderCostWithoutVatE6,
  startingCostE6,
} from '../../shared/fast-receiving';
import type { ReceiptLineRequest, ReceivingLine as OrderReceivingLine, RecordReceiptResult } from '../../shared/purchase-receipt';
import { formatFolio, type OwnerRefusalResult, type PurchaseOrder } from '../../shared/supplier-order';
import type { LotEntry, StockTracking } from '../../shared/traceability';
import type { AuthService } from '../auth/auth-service';
import type { LocalStore } from '../local-store/local-store';
import type { ProductCatalog } from '../local-store/product-catalog';
import type { ProductReader } from '../products/product-reader';
import { TraceabilityBook } from '../traceability/traceability-book';
import { uuidV7 } from '../uuid-v7';
import type { PurchaseOrderService } from './purchase-order-service';
import type { PurchaseReceiptService } from './purchase-receipt-service';
import type { SupplierService } from './supplier-service';

/** The most products a name search offers to pick from. */
const NAME_SEARCH_LIMIT = 20;

/** One piece, in thousandths: what a plain scan adds. */
const ONE_UNIT_MILLI = 1_000;

interface DraftRow {
  readonly id: string;
  readonly supplier_id: string;
  readonly supplier_name: string;
  readonly order_id: string | null;
  readonly order_folio: number | null;
  readonly content: string;
  readonly progress: string;
  readonly created_at: string;
  readonly updated_at: string;
}

/**
 * Spreads what arrived of each product over the lines of the order that ask for it: each line takes what it still misses,
 * in order, and whatever is left goes to the last line of the product, where it shows as «llegó de más».
 *
 * @param orderLines the lines of the order with what is still missing of each
 * @param arriving the lines of the panel that are on the order, with a quantity above zero and a cost
 * @returns the lines of the receipt, by line number of the order
 */
export function allocateToOrder(
  orderLines: readonly OrderReceivingLine[],
  arriving: readonly Pick<ReceivingLine, 'productId' | 'quantityMilli' | 'unitCostE6' | 'lots' | 'serials'>[],
): ReceiptLineRequest[] {
  const lines: ReceiptLineRequest[] = [];
  for (const line of arriving) {
    const targets = orderLines.filter(({ productId }) => productId === line.productId);
    let remaining = line.quantityMilli;
    targets.forEach((target, position) => {
      const isLast = position === targets.length - 1;
      const take = isLast ? remaining : Math.min(remaining, target.pendingMilli);
      if (take > 0) {
        lines.push({ lineNumber: target.lineNumber, quantityMilli: take, unitCostE6: line.unitCostE6 ?? 0, ...traceShare(line, line.quantityMilli - remaining, take) });
        remaining -= take;
      }
    });
  }
  return lines.sort((left, right) => left.lineNumber - right.lineNumber);
}

/**
 * The fast receiving panel (E1-77, ADR 0111): finds what was scanned by barcode, by package, by the code of the supplier or by
 * name; keeps the receipt in progress as a draft; and finishes it with the services of F2-13, so the stock, the cost, the
 * audit log, the operations for the core and what is owed come out exactly as from the receiving screen. What was not on the
 * order, or everything when there is no order, goes to an order created while receiving, sent and received at once.
 */
export class FastReceivingService {
  readonly #store: LocalStore;
  readonly #tenantId: string;
  readonly #auth: Pick<AuthService, 'currentUser'>;
  readonly #suppliers: Pick<SupplierService, 'find' | 'linksOfProduct' | 'setCodes'>;
  readonly #orders: Pick<PurchaseOrderService, 'get' | 'save' | 'markSent'>;
  readonly #receipts: Pick<PurchaseReceiptService, 'sheet' | 'record'>;
  readonly #reader: Pick<ProductReader, 'detail'>;
  readonly #catalog: Pick<ProductCatalog, 'findByCode' | 'packagingByCode' | 'search'>;
  readonly #sentOrdersOf: StatementSync;
  readonly #productsBySupplierCode: StatementSync;
  readonly #draftById: StatementSync;
  readonly #drafts: StatementSync;
  readonly #insertDraft: StatementSync;
  readonly #updateContent: StatementSync;
  readonly #updateProgress: StatementSync;
  readonly #deleteDraft: StatementSync;
  readonly #trace: TraceabilityBook;

  /**
   * @param store the open local database
   * @param tenantId the business
   * @param auth who is signed in
   * @param suppliers reads the suppliers and their codes, and links a code
   * @param orders reads, creates and sends orders
   * @param receipts reads what arrived of an order and records a receipt (F2-13)
   * @param reader reads a product whole, with its VAT and its cost
   * @param catalog finds products by barcode, by package and by name
   */
  constructor(
    store: LocalStore,
    tenantId: string,
    auth: Pick<AuthService, 'currentUser'>,
    suppliers: Pick<SupplierService, 'find' | 'linksOfProduct' | 'setCodes'>,
    orders: Pick<PurchaseOrderService, 'get' | 'save' | 'markSent'>,
    receipts: Pick<PurchaseReceiptService, 'sheet' | 'record'>,
    reader: Pick<ProductReader, 'detail'>,
    catalog: Pick<ProductCatalog, 'findByCode' | 'packagingByCode' | 'search'>,
  ) {
    this.#store = store;
    this.#tenantId = tenantId;
    this.#auth = auth;
    this.#suppliers = suppliers;
    this.#orders = orders;
    this.#receipts = receipts;
    this.#reader = reader;
    this.#trace = new TraceabilityBook(store, tenantId);
    this.#catalog = catalog;
    this.#sentOrdersOf = store.prepare(`
      SELECT id FROM purchase_order WHERE tenant_id = ? AND supplier_id = ? AND status = 'sent' ORDER BY folio DESC
    `);
    this.#productsBySupplierCode = store.prepare(`
      SELECT DISTINCT code.product_id FROM supplier_product_code AS code JOIN product ON product.id = code.product_id
      WHERE code.tenant_id = ? AND code.supplier_id = ? AND code.supplier_code = ? AND product.is_active = 1
      ORDER BY product.name
    `);
    const draftColumns = `
      SELECT draft.id, draft.supplier_id, supplier.name AS supplier_name, draft.order_id, purchase_order.folio AS order_folio,
        draft.content, draft.progress, draft.created_at, draft.updated_at
      FROM receiving_draft AS draft
      JOIN supplier ON supplier.id = draft.supplier_id
      LEFT JOIN purchase_order ON purchase_order.id = draft.order_id
    `;
    this.#draftById = store.prepare(`${draftColumns} WHERE draft.tenant_id = ? AND draft.id = ?`);
    this.#drafts = store.prepare(`${draftColumns} WHERE draft.tenant_id = ? ORDER BY draft.updated_at DESC`);
    this.#insertDraft = store.prepare(`
      INSERT INTO receiving_draft (id, tenant_id, supplier_id, order_id, content, progress, created_by, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    this.#updateContent = store.prepare('UPDATE receiving_draft SET content = ?, updated_at = ? WHERE tenant_id = ? AND id = ?');
    this.#updateProgress = store.prepare('UPDATE receiving_draft SET progress = ?, updated_at = ? WHERE tenant_id = ? AND id = ?');
    this.#deleteDraft = store.prepare('DELETE FROM receiving_draft WHERE tenant_id = ? AND id = ?');
  }

  /**
   * Lists the sent orders of a supplier that have not arrived whole, newest first.
   *
   * @param supplierId the supplier
   * @returns the open orders
   */
  openOrders(supplierId: string): OpenOrderSummary[] {
    const open: OpenOrderSummary[] = [];
    for (const { id } of this.#sentOrdersOf.all(this.#tenantId, supplierId) as unknown as { id: string }[]) {
      const sheet = this.#receipts.sheet(id);
      const order = this.#orders.get(id);
      if (sheet.status !== 'ready' || order === null || sheet.sheet.state === 'complete') {
        continue;
      }
      open.push({ orderId: id, folio: order.folio, sentAt: order.sentAt, lineCount: order.lines.length, partlyReceived: sheet.sheet.state === 'partial' });
    }
    return open;
  }

  /**
   * Lists the receipts in progress, newest first.
   *
   * @returns each draft with its supplier, its order and how many lines it has
   */
  listDrafts(): ReceivingDraftSummary[] {
    return (this.#drafts.all(this.#tenantId) as unknown as DraftRow[]).map((row) => {
      const draft = toDraft(row);
      return { id: draft.id, supplierName: draft.supplierName, orderFolio: draft.orderFolio, lineCount: draft.lines.filter((line) => line.quantityMilli > 0).length, updatedAt: draft.updatedAt };
    });
  }

  /**
   * Reads a receipt in progress, with the stock and the price of each product as they are now (E1-81): both change while the
   * draft waits, so the draft does not keep them.
   *
   * @param draftId the draft
   * @returns the draft, or null if there is none with that id
   */
  getDraft(draftId: string): ReceivingDraft | null {
    const row = this.#draftById.get(this.#tenantId, draftId) as unknown as DraftRow | undefined;
    if (row === undefined) {
      return null;
    }
    const draft = toDraft(row);
    return { ...draft, lines: draft.lines.map((line) => this.#withCurrentStockAndPrice(line)) };
  }

  #withCurrentStockAndPrice(line: ReceivingLine): ReceivingLine {
    const detail = this.#reader.detail(line.productId);
    return detail === null ? line : { ...line, stockMilli: detail.stockMilli, unitPriceE4: detail.unitPriceE4 };
  }

  /**
   * Starts a receipt of a supplier, against one of its sent orders or without an order. With an order, the draft starts with
   * its lines at zero, so the panel shows what was ordered and what already arrived.
   *
   * @param request the supplier and the order
   * @returns the new draft, or why there is none
   * @throws Error if nobody is signed in
   */
  start(request: StartReceivingRequest): StartReceivingResult {
    const user = this.#auth.currentUser();
    if (user === null) {
      throw new Error('Receiving goods needs a person signed in');
    }
    const supplier = this.#suppliers.find(request.supplierId);
    if (supplier === null || !supplier.isActive) {
      return { status: 'supplier_not_found' };
    }
    let lines: ReceivingLine[] = [];
    if (request.orderId !== null) {
      const sheet = this.#receipts.sheet(request.orderId);
      if (sheet.status === 'not_found') {
        return { status: 'order_not_found' };
      }
      if (sheet.status !== 'ready' || sheet.sheet.supplierId !== supplier.id) {
        return { status: 'order_not_open' };
      }
      lines = this.#linesOfOrder(sheet.sheet.lines, supplier.id);
    }
    const id = uuidV7();
    const now = new Date().toISOString();
    const content: ReceivingDraftContent = { lines, documentFolio: '', documentSubtotalCents: null, invoiceTotalCents: null };
    this.#insertDraft.run(id, this.#tenantId, supplier.id, request.orderId, JSON.stringify(content), JSON.stringify(NO_PROGRESS), user.id, now, now);
    return { status: 'started', draft: this.getDraft(id)! };
  }

  /**
   * Finds what was scanned or typed: a barcode of a product or of a package, a code of the supplier, or else words of the
   * name.
   *
   * @param request the supplier of the receipt and the text
   * @returns one product with what a scan adds, several to pick from, or `unknown`
   */
  lookup({ supplierId, text }: LookupReceivingRequest): LookupReceivingResult {
    const code = text.trim();
    if (code === '') {
      return { status: 'unknown' };
    }
    const byBarcode = this.#catalog.findByCode(code);
    if (byBarcode !== null) {
      const packaging = byBarcode.scannedPackagingId === undefined ? null : this.#catalog.packagingByCode(code);
      const product = this.#productOf(byBarcode.id, supplierId, null);
      if (product !== null) {
        return { status: 'found', product, unitsPerScanMilli: packaging?.unitsMilli ?? ONE_UNIT_MILLI };
      }
    }
    const bySupplierCode = (this.#productsBySupplierCode.all(this.#tenantId, supplierId, code) as unknown as { product_id: string }[]).flatMap(
      ({ product_id: productId }) => this.#productOf(productId, supplierId, code) ?? [],
    );
    const [only] = bySupplierCode;
    if (bySupplierCode.length === 1 && only !== undefined) {
      return { status: 'found', product: only, unitsPerScanMilli: ONE_UNIT_MILLI };
    }
    if (bySupplierCode.length > 1) {
      return { status: 'choose', products: bySupplierCode };
    }
    const byName = this.#catalog.search(code, NAME_SEARCH_LIMIT).flatMap((found) => this.#productOf(found.id, supplierId, null) ?? []);
    return byName.length === 0 ? { status: 'unknown' } : { status: 'choose', products: byName };
  }

  /**
   * Saves what the panel holds. Only the content changes: the supplier, the order and the progress are written here alone.
   *
   * @param request the draft and its content
   * @returns `saved` with the moment, or `not_found` when the draft was finished or discarded meanwhile
   * @throws Error if nobody is signed in
   */
  saveDraft({ draftId, content }: SaveReceivingDraftRequest): SaveReceivingDraftResult {
    if (this.#auth.currentUser() === null) {
      throw new Error('Saving a receipt in progress needs a person signed in');
    }
    const now = new Date().toISOString();
    const written = this.#updateContent.run(JSON.stringify(content), now, this.#tenantId, draftId);
    return Number(written.changes) === 1 ? { status: 'saved', updatedAt: now } : { status: 'not_found' };
  }

  /**
   * Throws a receipt in progress away. Nothing of it reached the stock, unless finishing it had already recorded a receipt,
   * which stays: a receipt is never deleted.
   *
   * @param draftId the draft
   * @throws Error if nobody is signed in
   */
  discardDraft(draftId: string): void {
    if (this.#auth.currentUser() === null) {
      throw new Error('Discarding a receipt in progress needs a person signed in');
    }
    this.#deleteDraft.run(this.#tenantId, draftId);
  }

  /**
   * Links a code nobody knew to a product, as a code of the supplier, so the next scan finds it. The other codes of the
   * supplier for the product stay. The same approval as editing the codes applies.
   *
   * @param request the supplier, the product, the code and the PIN of an owner when a cashier asks
   * @returns `linked` with the product as the panel shows it, or why not
   * @throws Error if nobody is signed in
   */
  linkCode({ supplierId, productId, code, ownerPin }: LinkReceivingCodeRequest): LinkReceivingCodeResult {
    const current = this.#suppliers.linksOfProduct(productId).find((link) => link.supplierId === supplierId)?.codes ?? [];
    const trimmed = code.trim();
    const codes = current.some((existing) => existing.supplierCode === trimmed) ? current : [...current, { supplierCode: trimmed, listCostE6: null, purchaseUnit: null }];
    const result = this.#suppliers.setCodes({ supplierId, productId, codes, ...(ownerPin === undefined ? {} : { ownerPin }) });
    if (result.status === 'saved' || result.status === 'unchanged') {
      const product = this.#productOf(productId, supplierId, trimmed);
      return product === null ? { status: 'product_not_found' } : { status: 'linked', product };
    }
    return result;
  }

  /**
   * Finishes a receipt in progress with the services of F2-13. What arrived of the products of the order is one receipt
   * against it; the rest is an order created now, sent and received at once. Each step saves its progress in the draft, so
   * finishing again after a failure continues where it stopped and never receives twice. The draft is deleted at the end.
   *
   * @param request the draft and the PIN of an owner when a cashier asks
   * @returns the receipts that were recorded, or why the draft was not finished
   * @throws Error if nobody is signed in, or the supplier or a product disappeared meanwhile
   */
  finish({ draftId, ownerPin }: FinishReceivingRequest): FinishReceivingResult {
    if (this.#auth.currentUser() === null) {
      throw new Error('Receiving goods needs a person signed in');
    }
    const draft = this.getDraft(draftId);
    if (draft === null) {
      return { status: 'not_found' };
    }
    const arriving = draft.lines.filter((line) => line.quantityMilli > 0);
    if (arriving.length === 0) {
      return { status: 'empty' };
    }
    const withoutCost = arriving.find((line) => line.unitCostE6 === null);
    if (withoutCost !== undefined) {
      return { status: 'missing_cost', productName: withoutCost.name };
    }
    const order = draft.orderId === null ? null : this.#orders.get(draft.orderId);
    const onOrderIds = new Set(order?.lines.map((line) => line.productId) ?? []);
    const onOrder = arriving.filter((line) => onOrderIds.has(line.productId));
    const extras = arriving.filter((line) => !onOrderIds.has(line.productId));
    const isSingleReceipt = onOrder.length === 0 || extras.length === 0;
    const pin = ownerPin === undefined ? {} : { ownerPin };
    const documentFolio = draft.documentFolio.trim() === '' ? null : draft.documentFolio.trim();
    const documentSubtotalCents = isSingleReceipt ? draft.documentSubtotalCents : null;
    let progress = draft.progress;
    const finished: FinishedReceipt[] = [];

    if (order !== null && onOrder.length > 0 && progress.mainReceiptId === null) {
      const sheet = this.#receipts.sheet(order.id);
      if (sheet.status !== 'ready') {
        return { status: 'order_not_open' };
      }
      const recorded = this.#receipts.record({ orderId: order.id, documentFolio, documentSubtotalCents, lines: allocateToOrder(sheet.sheet.lines, onOrder), ...pin });
      if (recorded.status !== 'recorded') {
        return receiptRefusal(recorded);
      }
      progress = this.#saveProgress(draft.id, { ...progress, mainReceiptId: recorded.receipt.id });
      finished.push({ folio: recorded.receipt.folio, orderFolio: order.folio, isCreatedOrder: false, totalCents: recorded.receipt.totalCents, differences: recorded.differences });
    }

    if (extras.length > 0 && progress.extraReceiptId === null) {
      const created = this.#createdOrder(draft, order, extras, progress, pin);
      if ('status' in created) {
        return created;
      }
      progress = created.progress;
      const recorded = this.#receipts.record({
        orderId: created.order.id,
        documentFolio,
        documentSubtotalCents,
        lines: created.order.lines.map((line) => {
          // The created order has one line per product that was not ordered, so each takes the lots or serials of its own.
          const arrived = extras.find((extra) => extra.productId === line.productId);
          return { lineNumber: line.lineNumber, quantityMilli: line.quantityMilli, unitCostE6: line.unitCostE6 ?? 0, ...(arrived === undefined ? {} : traceShare(arrived, 0, line.quantityMilli)) };
        }),
        ...pin,
      });
      if (recorded.status !== 'recorded') {
        return receiptRefusal(recorded);
      }
      progress = this.#saveProgress(draft.id, { ...progress, extraReceiptId: recorded.receipt.id });
      finished.push({ folio: recorded.receipt.folio, orderFolio: created.order.folio, isCreatedOrder: true, totalCents: recorded.receipt.totalCents, differences: recorded.differences });
    }

    this.#deleteDraft.run(this.#tenantId, draft.id);
    return { status: 'finished', receipts: finished };
  }

  /** The order for what was not on the order: created and sent once, then found again by its id from the progress. */
  #createdOrder(
    draft: ReceivingDraft,
    order: PurchaseOrder | null,
    extras: readonly ReceivingLine[],
    progress: ReceivingProgress,
    pin: { readonly ownerPin?: string },
  ): { readonly order: PurchaseOrder; readonly progress: ReceivingProgress } | OwnerRefusalResult {
    let createdId = progress.createdOrderId;
    let current = progress;
    if (createdId === null) {
      const saved = this.#orders.save({
        supplierId: draft.supplierId,
        notes: order === null ? 'Recibido sin pedido' : `Agregado al recibir ${formatFolio(order.folio)}`,
        lines: extras.map((line) => ({ productId: line.productId, supplierCode: line.supplierCode, quantityMilli: line.quantityMilli, unitCostE6: line.unitCostE6 })),
        ...pin,
      });
      if (saved.status === 'authorization_required' || saved.status === 'wrong_pin' || saved.status === 'locked') {
        return saved;
      }
      if (saved.status !== 'saved') {
        throw new Error(`The order for what was not ordered could not be created: ${saved.status}`);
      }
      createdId = saved.order.id;
      current = this.#saveProgress(draft.id, { ...current, createdOrderId: createdId });
    }
    const created = this.#orders.get(createdId);
    if (created === null) {
      throw new Error('The order created while receiving is gone');
    }
    if (created.status === 'sent') {
      return { order: created, progress: current };
    }
    const sent = this.#orders.markSent({ orderId: created.id, expectedRevision: created.revision, ...pin });
    if (sent.status === 'authorization_required' || sent.status === 'wrong_pin' || sent.status === 'locked') {
      return sent;
    }
    if (sent.status !== 'sent') {
      throw new Error(`The order created while receiving could not be sent: ${sent.status}`);
    }
    return { order: sent.order, progress: current };
  }

  #saveProgress(draftId: string, progress: ReceivingProgress): ReceivingProgress {
    this.#updateProgress.run(JSON.stringify(progress), new Date().toISOString(), this.#tenantId, draftId);
    return progress;
  }

  /** The lines of the order as lines of the panel, one per product, with nothing arriving yet. */
  #linesOfOrder(orderLines: readonly OrderReceivingLine[], supplierId: string): ReceivingLine[] {
    const byProduct = new Map<string, ReceivingLine>();
    for (const line of orderLines) {
      const known = byProduct.get(line.productId);
      if (known !== undefined) {
        byProduct.set(line.productId, { ...known, orderedMilli: known.orderedMilli + line.orderedMilli, alreadyReceivedMilli: known.alreadyReceivedMilli + line.receivedMilli });
        continue;
      }
      // Every line of an order names a product that exists: products are given up, never deleted.
      const product = this.#productOf(line.productId, supplierId, line.supplierCode);
      if (product === null) {
        continue;
      }
      // The cost of the order line was typed in a box that never said whether it had VAT (E1-81).
      const orderCostE6 = orderCostWithoutVatE6(line.estimatedCostE6, product.previousCostE6, product.taxRate);
      byProduct.set(line.productId, {
        ...product,
        name: line.description,
        orderedMilli: line.orderedMilli,
        alreadyReceivedMilli: line.receivedMilli,
        quantityMilli: 0,
        unitCostE6: startingCostE6(product, orderCostE6),
        orderCostE6,
      });
    }
    return [...byProduct.values()];
  }

  /** A product as the panel shows it, with the codes and the list cost of this supplier. */
  #productOf(productId: string, supplierId: string, scannedCode: string | null): ReceivingProduct | null {
    const detail = this.#reader.detail(productId);
    if (detail === null) {
      return null;
    }
    const codes = this.#suppliers.linksOfProduct(productId).find((link) => link.supplierId === supplierId)?.codes ?? [];
    const code = codes.find(({ supplierCode }) => supplierCode === scannedCode) ?? codes[0] ?? null;
    return {
      productId,
      name: detail.name,
      unit: detail.unit,
      taxRate: detail.taxRate,
      barcode: detail.barcodes[0] ?? null,
      supplierCode: code?.supplierCode ?? null,
      listCostE6: code?.listCostE6 ?? null,
      previousCostE6: detail.effectiveCostE6,
      stockMilli: detail.stockMilli,
      unitPriceE4: detail.unitPriceE4,
      ...trackingOf(this.#trace.flagsOf(productId).tracking),
    };
  }
}

function trackingOf(tracking: StockTracking): Pick<ReceivingProduct, 'tracking'> {
  return tracking === 'none' ? {} : { tracking };
}

/**
 * The part of the lots or serials of an arriving line that goes to one line of the order, when the line is split across
 * several lines of the order: the serials in order and the lots consumed from the first (ADR 0148).
 *
 * @param line the arriving line
 * @param offsetMilli what earlier lines of the order already took of it
 * @param takeMilli what this line of the order takes
 * @returns `{ lots }`, `{ serials }` or nothing
 */
export function traceShare(line: Pick<ReceivingLine, 'lots' | 'serials'>, offsetMilli: number, takeMilli: number): Pick<ReceiptLineRequest, 'lots' | 'serials'> {
  if (line.serials !== undefined && line.serials.length > 0) {
    return { serials: line.serials.slice(offsetMilli / 1000, (offsetMilli + takeMilli) / 1000) };
  }
  if (line.lots === undefined || line.lots.length === 0) {
    return {};
  }
  const lots: LotEntry[] = [];
  let start = 0;
  for (const lot of line.lots) {
    const end = start + lot.quantityMilli;
    const from = Math.max(start, offsetMilli);
    const to = Math.min(end, offsetMilli + takeMilli);
    if (to > from) {
      lots.push({ ...lot, quantityMilli: to - from });
    }
    start = end;
  }
  return { lots };
}

/** The refusals of recording a receipt, as answers of the panel. */
function receiptRefusal(result: Exclude<RecordReceiptResult, { status: 'recorded' }>): FinishReceivingResult {
  switch (result.status) {
    case 'not_found':
    case 'not_sent':
      return { status: 'order_not_open' };
    case 'empty':
      return { status: 'empty' };
    default:
      return result;
  }
}

function toDraft(row: DraftRow): ReceivingDraft {
  const content = JSON.parse(row.content) as ReceivingDraftContent;
  const progress = JSON.parse(row.progress) as ReceivingProgress;
  return {
    id: row.id,
    supplierId: row.supplier_id,
    supplierName: row.supplier_name,
    orderId: row.order_id,
    orderFolio: row.order_folio,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lines: content.lines,
    documentFolio: content.documentFolio,
    documentSubtotalCents: content.documentSubtotalCents,
    invoiceTotalCents: content.invoiceTotalCents,
    progress,
  };
}
