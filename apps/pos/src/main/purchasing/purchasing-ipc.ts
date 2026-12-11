import {
  PURCHASING_CHANNELS,
  type ChangeSupplierLinkResult,
  type CreateSuggestedOrdersResult,
  type DraftOrderRef,
  type DiscardOrderResult,
  type ExportOrderResult,
  type MarkOrderSentResult,
  type OrderMoreResult,
  type OrderCandidate,
  type PurchaseOrder,
  type PurchaseOrderSummary,
  type ReorderReport,
  type SaveOrderResult,
  type SaveSupplierResult,
  type SetReorderLevelResult,
  type SetSupplierCodesResult,
  type Supplier,
  type SupplierProductLink,
  type UnlinkSupplierResult,
} from '../../shared/supplier-order';
import { parseProductId } from '../inventory/inventory-request';
import type { OrderExporter } from './order-exporter';
import type { PurchaseOrderService } from './purchase-order-service';
import type { PurchaseReceiptService } from './purchase-receipt-service';
import type { CycleCountService } from '../inventory/cycle-count-service';
import type { PayableBook } from './payable-book';
import type { PayablesReport, PaySupplierResult, SupplierStatement } from '../../shared/supplier-payable';
import type { ReceivingSheetResult, RecordReceiptResult } from '../../shared/purchase-receipt';
import {
  parseChangeSupplierLinkRequest,
  parseCreateSuggestedOrdersRequest,
  parseExportOrderRequest,
  parseOrderActionRequest,
  parseOrderMoreRequest,
  parsePaySupplierRequest,
  parseRecordReceiptRequest,
  parsePath,
  parseSaveOrderRequest,
  parseSaveSupplierRequest,
  parseSearchOrderProductsRequest,
  parseSetReorderLevelRequest,
  parseSetSupplierCodesRequest,
  parseSupplierProductRef,
  parseUnlinkSupplierRequest,
  parseUuid,
  parseChooseProductsRequest,
  parseCloseCountRequest,
  parseSaveCountRequest,
  parseSetReorderLevelsRequest,
  parseAnswerReviewRequest,
  parseReviewDay,
  parseSaveReviewScheduleRequest,
} from './purchasing-request';
import type { SupplierService } from './supplier-service';
import type { OrderReviewService } from './order-review-service';
import { ORDER_REVIEW_CHANNELS } from '../../shared/order-review';

/** What the handlers of the purchase order answer with. */
export interface PurchasingServices {
  readonly suppliers: SupplierService;
  readonly orders: PurchaseOrderService;
  readonly receipts: PurchaseReceiptService;
  readonly payables: PayableBook;
  readonly counts: CycleCountService;
  readonly exporter: OrderExporter;
  /** The order-day review (E1-70); absent in tests that do not use it. */
  readonly reviews?: OrderReviewService;
}

/** Registers a channel that answers only while somebody is signed in, and only to the register screen. */
export type AnswerSignedIn = <Result>(channel: string, respond: (argument: unknown) => Result) => void;

/**
 * Registers what the main process answers to the screens of the purchase order (E1-44). Reading is for whoever is signed in,
 * and every change asks the owner (or the PIN of an owner) inside the service, which is where that rule lives.
 *
 * @param answerSignedIn registers a channel that refuses calls from any other page and while nobody is signed in
 * @param services the local data the answers come from
 */
export function registerPurchasingHandlers(answerSignedIn: AnswerSignedIn, { suppliers, orders, receipts, payables, counts, exporter, reviews }: PurchasingServices): void {
  answerSignedIn(PURCHASING_CHANNELS.listSuppliers, (includeInactive): Supplier[] => suppliers.list(includeInactive === true));
  answerSignedIn(PURCHASING_CHANNELS.saveSupplier, (request): SaveSupplierResult => suppliers.save(parseSaveSupplierRequest(request)));
  answerSignedIn(PURCHASING_CHANNELS.getSupplierLinks, (productId): SupplierProductLink[] => suppliers.linksOfProduct(parseProductId(productId)));
  answerSignedIn(PURCHASING_CHANNELS.setSupplierCodes, (request): SetSupplierCodesResult => suppliers.setCodes(parseSetSupplierCodesRequest(request)));
  answerSignedIn(PURCHASING_CHANNELS.changeSupplierLink, (request): ChangeSupplierLinkResult => suppliers.changeLink(parseChangeSupplierLinkRequest(request)));
  answerSignedIn(PURCHASING_CHANNELS.findDraftsWithProduct, (ref): DraftOrderRef[] => suppliers.draftsWithProduct(parseSupplierProductRef(ref)));
  answerSignedIn(PURCHASING_CHANNELS.unlinkSupplier, (request): UnlinkSupplierResult => suppliers.unlink(parseUnlinkSupplierRequest(request)));
  answerSignedIn(PURCHASING_CHANNELS.searchOrderProducts, (request): OrderCandidate[] => orders.search(parseSearchOrderProductsRequest(request)));
  answerSignedIn(PURCHASING_CHANNELS.suggestOrderProducts, (supplierId): OrderCandidate[] => orders.suggest(parseUuid(supplierId, 'a supplier')));
  answerSignedIn(PURCHASING_CHANNELS.setReorderLevel, (request): SetReorderLevelResult => orders.setReorderLevel(parseSetReorderLevelRequest(request)));
  answerSignedIn(PURCHASING_CHANNELS.listOrders, (): PurchaseOrderSummary[] => orders.list());
  answerSignedIn(PURCHASING_CHANNELS.getOrder, (orderId): PurchaseOrder | null => orders.get(parseUuid(orderId, 'an order')));
  answerSignedIn(PURCHASING_CHANNELS.saveOrder, (request): SaveOrderResult => orders.save(parseSaveOrderRequest(request)));
  answerSignedIn(PURCHASING_CHANNELS.markOrderSent, (request): MarkOrderSentResult => orders.markSent(parseOrderActionRequest(request)));
  answerSignedIn(PURCHASING_CHANNELS.discardOrder, (request): DiscardOrderResult => orders.discard(parseOrderActionRequest(request)));
  answerSignedIn(PURCHASING_CHANNELS.exportOrder, (request): Promise<ExportOrderResult> => exporter.export(parseExportOrderRequest(request)));
  answerSignedIn(PURCHASING_CHANNELS.orderMore, (request): OrderMoreResult => orders.orderMore(parseOrderMoreRequest(request)));
  answerSignedIn(PURCHASING_CHANNELS.revealFile, (path): void => exporter.reveal(parsePath(path)));
  answerSignedIn(PURCHASING_CHANNELS.reorderReport, (): ReorderReport => orders.reorderReport());
  answerSignedIn(PURCHASING_CHANNELS.reorderLevelOf, (productId): OrderCandidate | null => orders.reorderLevelOf(parseProductId(productId)));
  answerSignedIn(PURCHASING_CHANNELS.createSuggestedOrders, (request): CreateSuggestedOrdersResult => orders.createSuggestedOrders(parseCreateSuggestedOrdersRequest(request)));
  answerSignedIn(PURCHASING_CHANNELS.receivingSheet, (orderId): ReceivingSheetResult => receipts.sheet(parseUuid(orderId, 'an order')));
  answerSignedIn(PURCHASING_CHANNELS.recordReceipt, (request): RecordReceiptResult => receipts.record(parseRecordReceiptRequest(request)));
  answerSignedIn(PURCHASING_CHANNELS.payablesReport, (): PayablesReport => payables.report());
  answerSignedIn(PURCHASING_CHANNELS.supplierStatement, (supplierId): SupplierStatement | null => payables.statement(parseUuid(supplierId, 'a supplier')));
  answerSignedIn(PURCHASING_CHANNELS.paySupplier, (request): PaySupplierResult => payables.pay(parsePaySupplierRequest(request)));
  answerSignedIn(PURCHASING_CHANNELS.startCount, (request) => counts.start(parseChooseProductsRequest(request)));
  answerSignedIn(PURCHASING_CHANNELS.openCounts, () => counts.listOpen());
  answerSignedIn(PURCHASING_CHANNELS.countSheet, (countId) => counts.sheet(parseUuid(countId, 'a count')));
  answerSignedIn(PURCHASING_CHANNELS.saveCount, (request) => counts.save(parseSaveCountRequest(request)));
  answerSignedIn(PURCHASING_CHANNELS.countReview, (countId) => counts.review(parseUuid(countId, 'a count')));
  answerSignedIn(PURCHASING_CHANNELS.approveCount, (request) => counts.approve(parseCloseCountRequest(request)));
  answerSignedIn(PURCHASING_CHANNELS.discardCount, (request) => counts.discard(parseCloseCountRequest(request)));
  answerSignedIn(PURCHASING_CHANNELS.levelSheet, (request) => counts.levelSheet(parseChooseProductsRequest(request)));
  answerSignedIn(PURCHASING_CHANNELS.setReorderLevels, (request) => orders.setReorderLevels(parseSetReorderLevelsRequest(request)));
  if (reviews !== undefined) {
    answerSignedIn(ORDER_REVIEW_CHANNELS.status, () => reviews.status());
    answerSignedIn(ORDER_REVIEW_CHANNELS.sheet, () => reviews.sheet());
    answerSignedIn(ORDER_REVIEW_CHANNELS.answer, (request) => reviews.answer(parseAnswerReviewRequest(request)));
    answerSignedIn(ORDER_REVIEW_CHANNELS.finish, (day) => reviews.finish(parseReviewDay(day)));
    answerSignedIn(ORDER_REVIEW_CHANNELS.saveSchedule, (request) => reviews.saveSchedule(parseSaveReviewScheduleRequest(request)));
  }
}
