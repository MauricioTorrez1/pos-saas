import type { Unit } from '@pos-saas/money';

/** The longest name of a supplier. It is the limit of the contract with the core. */
import type { ReceivedState, ReceivingSheetResult, RecordReceiptRequest, RecordReceiptResult } from './purchase-receipt';
import type {
  ApproveCountResult,
  ChooseProductsRequest,
  CloseCountRequest,
  CountReview,
  CountSheet,
  DiscardCountResult,
  LevelSheetLine,
  OpenCount,
  SaveCountRequest,
  SaveCountResult,
  SetReorderLevelsRequest,
  SetReorderLevelsResult,
  StartCountResult,
} from './cycle-count';
import type { PayablesReport, PaySupplierRequest, PaySupplierResult, SupplierStatement } from './supplier-payable';

export const MAX_SUPPLIER_NAME_LENGTH = 100;
/** The longest contact text of a supplier (phone, e-mail, who to ask for). */
export const MAX_SUPPLIER_CONTACT_LENGTH = 200;
/** The longest note, of a supplier or of an order. */
export const MAX_NOTES_LENGTH = 500;
/** The longest code a supplier gives to a product. */
export const MAX_SUPPLIER_CODE_LENGTH = 64;
/** The longest description of a purchase presentation, such as "Caja con 12 piezas". */
export const MAX_PURCHASE_UNIT_LENGTH = 60;
/** The most codes one supplier can have for one product. */
export const MAX_CODES_PER_SUPPLIER_PRODUCT = 10;
/** The most lines an order has. */
export const MAX_ORDER_LINES = 200;
/** The most a line orders, in thousandths of the unit: 100,000 units. It keeps every total inside a safe integer. */
export const MAX_ORDER_QUANTITY_MILLI = 100_000_000;
/** The highest cost per unit an order accepts, in millionths of a peso: $1,000,000.00. */
export const MAX_ORDER_UNIT_COST_E6 = 1_000_000_000_000;
/** The highest reorder level, in thousandths of the unit. */
export const MAX_REORDER_LEVEL_MILLI = 1_000_000_000;
/** The most days of credit or of delivery a supplier can have: a year. It is the limit of the contract with the core. */
export const MAX_SUPPLIER_DAYS = 365;

const COST_SCALE_PER_CENT = 10_000_000n;

/**
 * Works out what a line of an order costs: a cost per unit in millionths of a peso times a quantity in thousandths of the
 * unit, in cents, rounded half up like every line of the register (ADR 0011). It never uses a decimal number.
 *
 * @param unitCostE6 the estimated cost per unit in millionths of a peso: $58.25 is 58250000
 * @param quantityMilli the quantity in thousandths of the unit: 2.5 m is 2500
 * @returns the amount in cents
 * @throws RangeError if the cost or the quantity is not a whole number of zero or more, or the amount is too big
 */
export function orderLineCents(unitCostE6: number, quantityMilli: number): number {
  if (!Number.isSafeInteger(unitCostE6) || unitCostE6 < 0 || !Number.isSafeInteger(quantityMilli) || quantityMilli < 0) {
    throw new RangeError('The cost and the quantity must be whole numbers of zero or more');
  }
  const cents = (BigInt(unitCostE6) * BigInt(quantityMilli) + COST_SCALE_PER_CENT / 2n) / COST_SCALE_PER_CENT;
  if (cents > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new RangeError('The amount of the line is too big');
  }
  return Number(cents);
}

/** A supplier of the business. It is given up, never deleted: the orders already sent point at it. */
export interface Supplier {
  /** UUIDv7 of the supplier. */
  readonly id: string;
  readonly name: string;
  readonly contact: string | null;
  readonly notes: string | null;
  /** False once the supplier was given up: it is not offered for a new order. */
  readonly isActive: boolean;
  /** Days of credit it gives from the day the goods arrive; 0 is cash on delivery (F2-11). */
  readonly paymentTermsDays: number;
  /** Days its deliveries take from the day the order is sent, or null when it is not known (F2-11). */
  readonly leadTimeDays: number | null;
  /** Goes up by one with every change, so a screen can tell that the supplier changed while it was edited. */
  readonly revision: number;
}

/** What a supplier calls a product, and what it asks for it. */
export interface SupplierCode {
  /** The code or SKU of the supplier. */
  readonly supplierCode: string;
  /** The list cost per unit of the register in millionths of a peso, when the supplier's list is known. */
  readonly listCostE6: number | null;
  /** How the supplier sells it, such as "Caja con 12". Informative: the cost and the quantity are per unit of the product. */
  readonly purchaseUnit: string | null;
}

/** The codes one supplier gives to one product. */
export interface SupplierProductLink {
  readonly supplierId: string;
  readonly supplierName: string;
  readonly productId: string;
  readonly codes: readonly SupplierCode[];
}

/** Why an owner's approval was not given. The same answers as the other screens that need an owner. */
export type OwnerRefusalResult =
  | { readonly status: 'authorization_required' }
  | { readonly status: 'wrong_pin'; readonly attemptsLeft: number }
  | { readonly status: 'locked'; readonly until: string };

/** What the person asks for to add or change a supplier. */
export interface SaveSupplierRequest {
  /** The supplier to change. Without it, a new one is added. */
  readonly supplierId?: string;
  /** The revision the screen saw. Required with `supplierId`. */
  readonly expectedRevision?: number;
  readonly name: string;
  readonly contact: string | null;
  readonly notes: string | null;
  readonly isActive: boolean;
  /** Days of credit, from 0 (cash on delivery) to 365. Without it, a new supplier has 0 and a change keeps what it had. */
  readonly paymentTermsDays?: number;
  /** Days of delivery from 0 to 365, or null when unknown. Without it, a new supplier has null and a change keeps it. */
  readonly leadTimeDays?: number | null;
  /** The PIN of an owner, when a cashier asks. */
  readonly ownerPin?: string;
}

/** How saving a supplier ended. */
export type SaveSupplierResult =
  | { readonly status: 'saved'; readonly supplier: Supplier }
  /** Nothing differs from what is stored, so nothing was written. */
  | { readonly status: 'unchanged'; readonly supplier: Supplier }
  | { readonly status: 'duplicate_name'; readonly supplierId: string; readonly name: string }
  | { readonly status: 'stale'; readonly supplier: Supplier }
  | { readonly status: 'not_found' }
  | OwnerRefusalResult;

/** What the person asks for to set the codes one supplier gives to one product. An empty list removes them all. */
export interface SetSupplierCodesRequest {
  readonly supplierId: string;
  readonly productId: string;
  readonly codes: readonly SupplierCode[];
  readonly ownerPin?: string;
}

/** How setting the codes ended. */
export type SetSupplierCodesResult =
  | { readonly status: 'saved'; readonly links: readonly SupplierProductLink[] }
  | { readonly status: 'unchanged'; readonly links: readonly SupplierProductLink[] }
  | { readonly status: 'supplier_not_found' }
  | { readonly status: 'product_not_found' }
  | OwnerRefusalResult;

/**
 * What the person asks for to change one supplier of a product from the product panel (E1-58): another supplier, other
 * codes or another list cost. When the supplier changes, the codes move to the new one and the old one loses them, in one
 * transaction.
 */
export interface ChangeSupplierLinkRequest {
  readonly productId: string;
  /** The supplier the product has now. */
  readonly fromSupplierId: string;
  /** The supplier it will have: the same one to change only the codes or the cost. */
  readonly toSupplierId: string;
  /** The codes the product will have with that supplier. At least one: removing them all is {@link UnlinkSupplierRequest}. */
  readonly codes: readonly SupplierCode[];
  readonly ownerPin?: string;
}

/** How changing a supplier of a product ended. */
export type ChangeSupplierLinkResult =
  | { readonly status: 'saved'; readonly links: readonly SupplierProductLink[] }
  | { readonly status: 'unchanged'; readonly links: readonly SupplierProductLink[] }
  /** The product no longer has codes of the supplier it had: another screen changed it. */
  | { readonly status: 'not_linked'; readonly links: readonly SupplierProductLink[] }
  /** The new supplier already has codes for this product: edit that row instead. */
  | { readonly status: 'already_linked'; readonly supplierName: string }
  /** The new supplier does not exist or was given up. */
  | { readonly status: 'supplier_not_found' }
  | { readonly status: 'product_not_found' }
  | OwnerRefusalResult;

/** A draft order of a supplier that has a product on it. */
export interface DraftOrderRef {
  readonly orderId: string;
  readonly folio: number;
}

/** Which product and which supplier, to ask what removing that supplier would leave behind. */
export interface SupplierProductRef {
  readonly supplierId: string;
  readonly productId: string;
}

/** What the person asks for to remove a supplier from a product (E1-58). Sent orders are never touched. */
export interface UnlinkSupplierRequest {
  readonly supplierId: string;
  readonly productId: string;
  /** True takes the product off the drafts of that supplier too; false (the default the screen offers) keeps it there. */
  readonly removeFromDrafts: boolean;
  readonly ownerPin?: string;
}

/** How removing a supplier from a product ended. */
export type UnlinkSupplierResult =
  | { readonly status: 'removed'; readonly links: readonly SupplierProductLink[]; readonly draftsChanged: number }
  | { readonly status: 'not_linked'; readonly links: readonly SupplierProductLink[] }
  | OwnerRefusalResult;

/** What the person asks for to find products to order. */
export interface SearchOrderProductsRequest {
  /** The supplier the order is for, so its codes are searched and shown. Null looks only at names and barcodes. */
  readonly supplierId: string | null;
  /** A barcode, a code of the supplier, or words of the name. */
  readonly text: string;
}

/** A product that can go on an order, with what the screen needs to fill the line. */
export interface OrderCandidate {
  readonly productId: string;
  readonly name: string;
  readonly unit: Unit;
  /** The first barcode of the product, or null if it has none. */
  readonly barcode: string | null;
  /** The sum of the ledger, in thousandths of the unit. */
  readonly stockMilli: number;
  /** The cost of the supplier's list if it has one for this product, else the cost of the product. Null if neither is known. */
  readonly estimatedCostE6: number | null;
  /** The codes this supplier gives to the product, the one that was searched first. */
  readonly supplierCodes: readonly SupplierCode[];
  readonly minimumMilli: number | null;
  /** The stock at which an order is suggested; null means the minimum (F2-12). */
  readonly reorderPointMilli: number | null;
  readonly maximumMilli: number | null;
  /** What to order to get back to the reorder level, or null when the product has no level or is not low. Never forced. */
  readonly suggestedMilli: number | null;
  /** How it was found. */
  readonly matchedBy: 'barcode' | 'supplier_code' | 'name' | 'low_stock';
}

/**
 * When to order a product and how far to fill. The minimum is above zero, the reorder point is at least the minimum, and the
 * maximum is above both.
 */
export interface SetReorderLevelRequest {
  readonly productId: string;
  readonly minimumMilli: number;
  /** Suggest an order at or below here. Without it (or null), the minimum is the reorder point. */
  readonly reorderPointMilli?: number | null;
  /** Order up to here. Without it, the suggestion fills up to twice the reorder point. */
  readonly maximumMilli: number | null;
  readonly ownerPin?: string;
}

/** How setting a reorder level ended. */
export type SetReorderLevelResult =
  | { readonly status: 'saved'; readonly candidate: OrderCandidate }
  | { readonly status: 'product_not_found' }
  | OwnerRefusalResult;

/** One line of an order as the screen asks to save it. */
export interface OrderLineRequest {
  readonly productId: string;
  /** The code of the supplier printed on the line, or null. */
  readonly supplierCode: string | null;
  /** In thousandths of the unit of the product, above zero. */
  readonly quantityMilli: number;
  /** The estimated cost per unit in millionths of a peso, or null when it is not known. */
  readonly unitCostE6: number | null;
}

/** What the person asks for to save an order as a draft. */
export interface SaveOrderRequest {
  /** The draft to change. Without it, a new one is created. */
  readonly orderId?: string;
  /** The revision the screen saw. Required with `orderId`. */
  readonly expectedRevision?: number;
  readonly supplierId: string;
  readonly notes: string | null;
  readonly lines: readonly OrderLineRequest[];
  readonly ownerPin?: string;
}

/** A line of a saved order. The name, the barcode and the code are copied, so the order reads the same later. */
export interface OrderLine {
  readonly lineNumber: number;
  readonly productId: string;
  readonly description: string;
  readonly supplierCode: string | null;
  readonly barcode: string | null;
  readonly unit: Unit;
  readonly quantityMilli: number;
  readonly unitCostE6: number | null;
  /** Null when the cost is not known. */
  readonly lineTotalCents: number | null;
}

/** The state of an order. A sent order never changes again. */
export type OrderStatus = 'draft' | 'sent';

/** An order to a supplier, a document of the register: it moves no stock (the reception is F2-13). */
export interface PurchaseOrder {
  /** UUIDv7 of the order. */
  readonly id: string;
  /** The number the owner reads aloud, from 1 and without gaps per business. */
  readonly folio: number;
  readonly supplierId: string;
  readonly supplierName: string;
  readonly status: OrderStatus;
  readonly notes: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  /** When it was marked as sent, or null for a draft. */
  readonly sentAt: string | null;
  readonly revision: number;
  readonly lines: readonly OrderLine[];
  /** The sum of the lines that have a cost, in cents. */
  readonly totalCents: number;
  /** How many lines have no cost and so are not in the total. */
  readonly linesWithoutCost: number;
}

/** An order in the list. */
export interface PurchaseOrderSummary {
  readonly id: string;
  readonly folio: number;
  readonly supplierName: string;
  readonly status: OrderStatus;
  readonly updatedAt: string;
  readonly lineCount: number;
  readonly totalCents: number;
  /** How far a sent order arrived (F2-13); a draft is always `none`. */
  readonly receivedState: ReceivedState;
}

/** How saving a draft ended. */
export type SaveOrderResult =
  | { readonly status: 'saved'; readonly order: PurchaseOrder }
  | { readonly status: 'not_found' }
  | { readonly status: 'supplier_not_found' }
  /** One of the products no longer exists. */
  | { readonly status: 'product_not_found'; readonly productId: string }
  /** The order was sent or changed after the screen loaded it, so nothing was written. */
  | { readonly status: 'stale'; readonly order: PurchaseOrder }
  | OwnerRefusalResult;

/** What the person asks for when they act on a saved order. */
export interface OrderActionRequest {
  readonly orderId: string;
  /** The revision the screen saw. */
  readonly expectedRevision: number;
  readonly ownerPin?: string;
}

/** How marking an order as sent ended. */
export type MarkOrderSentResult =
  | { readonly status: 'sent'; readonly order: PurchaseOrder }
  | { readonly status: 'not_found' }
  | { readonly status: 'stale'; readonly order: PurchaseOrder }
  | { readonly status: 'already_sent'; readonly order: PurchaseOrder }
  | { readonly status: 'empty' }
  | OwnerRefusalResult;

/** How discarding a draft ended. */
export type DiscardOrderResult =
  | { readonly status: 'discarded' }
  | { readonly status: 'not_found' }
  | { readonly status: 'stale'; readonly order: PurchaseOrder }
  | { readonly status: 'already_sent'; readonly order: PurchaseOrder }
  | OwnerRefusalResult;

/** The files an order can be turned into. */
export type OrderFileFormat = 'xlsx' | 'pdf';

/** What the person asks for to get a file of an order. */
export interface ExportOrderRequest {
  readonly orderId: string;
  readonly format: OrderFileFormat;
  readonly ownerPin?: string;
}

/** How exporting ended. */
export type ExportOrderResult =
  | { readonly status: 'saved'; readonly path: string }
  /** The person closed the window to choose where to save. */
  | { readonly status: 'cancelled' }
  | { readonly status: 'not_found' }
  | { readonly status: 'failed'; readonly message: string }
  | OwnerRefusalResult;

/** What the screens of the purchase order reach in the main process (E1-44, ADR 0059). */
/** Adds one product to the draft order of a supplier, from the product panel («Pedir más»). */
export interface OrderMoreRequest {
  readonly productId: string;
  readonly supplierId: string;
  /**
   * How much to order, in thousandths of the unit (E1-70). Without it the suggestion is used and a product already on the
   * draft is left alone; with it, a product already on the draft takes this quantity instead.
   */
  readonly quantityMilli?: number;
  readonly ownerPin?: string;
}

export type OrderMoreResult =
  | { readonly status: 'added'; readonly order: PurchaseOrder; readonly quantityMilli: number }
  | { readonly status: 'already_in_order'; readonly order: PurchaseOrder }
  | { readonly status: 'not_found' }
  | { readonly status: 'supplier_not_found' }
  | { readonly status: 'product_not_found'; readonly productId: string }
  | { readonly status: 'full' }
  | { readonly status: 'stale'; readonly order: PurchaseOrder }
  | OwnerRefusalResult;

/** A product at or below its reorder point, in the reorder report (F2-12). */
export interface ReorderLine {
  readonly productId: string;
  readonly name: string;
  readonly unit: Unit;
  readonly stockMilli: number;
  readonly minimumMilli: number;
  readonly reorderPointMilli: number | null;
  readonly maximumMilli: number | null;
  /** What to order to fill the product up, never forced. */
  readonly suggestedMilli: number;
  /** True when the stock is at or below the minimum, not only the reorder point. */
  readonly urgent: boolean;
  /** What was sold per day over the last 30 days, in thousandths, rounded half up. */
  readonly dailySalesMilli: number;
  /** Whole days the stock lasts at that pace, or null when nothing sold or there is no stock. */
  readonly daysOfStock: number | null;
  /** The code of the chosen supplier, or null. */
  readonly supplierCode: string | null;
  /** The list cost of the chosen supplier, else the cost of the product, or null. */
  readonly unitCostE6: number | null;
  /** The amount of the suggestion at that cost, or null without a cost. */
  readonly lineTotalCents: number | null;
  /** True when a draft of this supplier already has the product, so creating the orders leaves it as it is. */
  readonly inDraft: boolean;
}

/** The low products one supplier would bring: the one with the lowest list cost among those with codes for them. */
export interface ReorderGroup {
  /** Null for the products that no supplier has codes for. */
  readonly supplierId: string | null;
  readonly supplierName: string | null;
  readonly paymentTermsDays: number | null;
  readonly leadTimeDays: number | null;
  readonly lines: readonly ReorderLine[];
  /** The sum of the lines that have a cost, in cents. */
  readonly totalCents: number;
}

/** Everything that is at or below its reorder point, grouped by supplier, for RF-049. */
export interface ReorderReport {
  readonly groups: readonly ReorderGroup[];
  /** How many products are low in all. */
  readonly lowCount: number;
}

/** What the person asks for to turn the report into draft orders. */
export interface CreateSuggestedOrdersRequest {
  /** The suppliers whose groups become drafts. */
  readonly supplierIds: readonly string[];
  readonly ownerPin?: string;
}

/** A draft that the report created or filled. */
export interface SuggestedOrderRef {
  readonly orderId: string;
  readonly folio: number;
  readonly supplierName: string;
  /** How many products were added to it. */
  readonly added: number;
}

/** How creating the drafts ended. */
export type CreateSuggestedOrdersResult =
  | { readonly status: 'created'; readonly orders: readonly SuggestedOrderRef[] }
  /** None of the chosen suppliers has a low product that is not already in its draft. */
  | { readonly status: 'nothing_to_order' }
  | OwnerRefusalResult;

export interface PurchasingApi {
  listSuppliers(includeInactive: boolean): Promise<Supplier[]>;
  saveSupplier(request: SaveSupplierRequest): Promise<SaveSupplierResult>;
  getSupplierLinks(productId: string): Promise<SupplierProductLink[]>;
  setSupplierCodes(request: SetSupplierCodesRequest): Promise<SetSupplierCodesResult>;
  /** Changes the supplier, the codes or the list cost of one supplier row of a product (E1-58). */
  changeSupplierLink(request: ChangeSupplierLinkRequest): Promise<ChangeSupplierLinkResult>;
  /** The draft orders of a supplier that have the product, so the screen can say so before removing the supplier. */
  findDraftsWithProduct(ref: SupplierProductRef): Promise<DraftOrderRef[]>;
  /** Removes a supplier from a product (E1-58). */
  unlinkSupplier(request: UnlinkSupplierRequest): Promise<UnlinkSupplierResult>;
  searchOrderProducts(request: SearchOrderProductsRequest): Promise<OrderCandidate[]>;
  suggestOrderProducts(supplierId: string): Promise<OrderCandidate[]>;
  setReorderLevel(request: SetReorderLevelRequest): Promise<SetReorderLevelResult>;
  listOrders(): Promise<PurchaseOrderSummary[]>;
  getOrder(orderId: string): Promise<PurchaseOrder | null>;
  saveOrder(request: SaveOrderRequest): Promise<SaveOrderResult>;
  markOrderSent(request: OrderActionRequest): Promise<MarkOrderSentResult>;
  discardOrder(request: OrderActionRequest): Promise<DiscardOrderResult>;
  exportOrder(request: ExportOrderRequest): Promise<ExportOrderResult>;
  revealFile(path: string): Promise<void>;
  /**
   * Adds a product to the draft order of a supplier, or starts one. The quantity fills the product up to its maximum,
   * or is one unit when it has no reorder level, and the cost is the list cost of that supplier.
   */
  orderMore(request: OrderMoreRequest): Promise<OrderMoreResult>;
  /** Lists every product at or below its reorder point, grouped by the supplier that would bring it (F2-12). */
  reorderReport(): Promise<ReorderReport>;
  /** The stock and the reorder levels of one product, for the product panel (E1-70), or null if it does not exist. */
  reorderLevelOf(productId: string): Promise<OrderCandidate | null>;
  /** Turns groups of the reorder report into drafts: a new one per supplier, or its newest draft (F2-12). */
  createSuggestedOrders(request: CreateSuggestedOrdersRequest): Promise<CreateSuggestedOrdersResult>;
  /** What arrived of a sent order and its receipts (F2-13). */
  receivingSheet(orderId: string): Promise<ReceivingSheetResult>;
  /** Records goods that arrived against a sent order (F2-13). */
  recordReceipt(request: RecordReceiptRequest): Promise<RecordReceiptResult>;
  /** What is owed to every supplier, by age (F2-14). */
  payablesReport(): Promise<PayablesReport>;
  /** The account of one supplier, or null if there is no such supplier (F2-14). */
  supplierStatement(supplierId: string): Promise<SupplierStatement | null>;
  /** Pays a supplier against one receipt (F2-14). */
  paySupplier(request: PaySupplierRequest): Promise<PaySupplierResult>;
  /** Starts a blind count of the chosen products (F2-16). */
  startCount(request: ChooseProductsRequest): Promise<StartCountResult>;
  /** The counts that are not closed (F2-16). */
  openCounts(): Promise<OpenCount[]>;
  /** The sheet of an open count, or null (F2-16). */
  countSheet(countId: string): Promise<CountSheet | null>;
  /** Saves what was counted and gives the differences (F2-16). */
  saveCount(request: SaveCountRequest): Promise<SaveCountResult>;
  /** The differences of a count, or null (F2-16). */
  countReview(countId: string): Promise<CountReview | null>;
  /** Approves a count: its differences become adjustments (F2-16). */
  approveCount(request: CloseCountRequest): Promise<ApproveCountResult>;
  /** Closes a count without touching the stock (F2-16). */
  discardCount(request: CloseCountRequest): Promise<DiscardCountResult>;
  /** The minimums and maximums of the chosen products (F2-16). */
  levelSheet(request: ChooseProductsRequest): Promise<LevelSheetLine[]>;
  /** Saves the levels of several products with one approval (F2-16). */
  setReorderLevels(request: SetReorderLevelsRequest): Promise<SetReorderLevelsResult>;
}

/** The names of the channels of the purchase order bridge. */
export const PURCHASING_CHANNELS = {
  listSuppliers: 'purchasing:list-suppliers',
  saveSupplier: 'purchasing:save-supplier',
  getSupplierLinks: 'purchasing:get-supplier-links',
  setSupplierCodes: 'purchasing:set-supplier-codes',
  changeSupplierLink: 'purchasing:change-supplier-link',
  findDraftsWithProduct: 'purchasing:find-drafts-with-product',
  unlinkSupplier: 'purchasing:unlink-supplier',
  searchOrderProducts: 'purchasing:search-products',
  suggestOrderProducts: 'purchasing:suggest-products',
  setReorderLevel: 'purchasing:set-reorder-level',
  listOrders: 'purchasing:list-orders',
  getOrder: 'purchasing:get-order',
  saveOrder: 'purchasing:save-order',
  markOrderSent: 'purchasing:mark-sent',
  discardOrder: 'purchasing:discard-order',
  exportOrder: 'purchasing:export-order',
  revealFile: 'purchasing:reveal-file',
  orderMore: 'purchasing:order-more',
  reorderReport: 'purchasing:reorder-report',
  reorderLevelOf: 'purchasing:reorder-level-of',
  createSuggestedOrders: 'purchasing:create-suggested-orders',
  receivingSheet: 'purchasing:receiving-sheet',
  recordReceipt: 'purchasing:record-receipt',
  payablesReport: 'purchasing:payables-report',
  supplierStatement: 'purchasing:supplier-statement',
  paySupplier: 'purchasing:pay-supplier',
  startCount: 'purchasing:start-count',
  openCounts: 'purchasing:open-counts',
  countSheet: 'purchasing:count-sheet',
  saveCount: 'purchasing:save-count',
  countReview: 'purchasing:count-review',
  approveCount: 'purchasing:approve-count',
  discardCount: 'purchasing:discard-count',
  levelSheet: 'purchasing:level-sheet',
  setReorderLevels: 'purchasing:set-reorder-levels',
} as const;

/**
 * Writes a folio the way it is printed and read aloud.
 *
 * @param folio the number of the order
 * @returns text such as "PED-0007"
 */
export function formatFolio(folio: number): string {
  return `PED-${String(folio).padStart(4, '0')}`;
}
