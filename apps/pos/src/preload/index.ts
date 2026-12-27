import { contextBridge, ipcRenderer } from 'electron';

import { EXIT_CHANNELS, type ExitApi } from '../shared/exit-api';
import { CATALOG_EXPORT_CHANNELS, type CatalogExportApi } from '../shared/catalog-export';
import { DASHBOARD_CHANNELS, type DashboardApi } from '../shared/dashboard-api';
import { DAY_SALES_CHANNELS } from '../shared/day-sales';
import { EXPENSE_CHANNELS, type ExpensesApi } from '../shared/expenses';
import { MISSING_CHANNELS, type MissingItemsApi } from '../shared/missing-items';
import { IPC_CHANNELS, type PosApi } from '../shared/pos-api';
import { QUOTE_CHANNELS, type QuotesApi } from '../shared/quotes';
import { REPAIR_PHOTO_CHANNELS, type RepairPhotosApi } from '../shared/repair-photos';
import { REPAIR_CHANNELS, type RepairsApi } from '../shared/repairs';
import { TRACEABILITY_CHANNELS, type TraceabilityApi } from '../shared/traceability';
import { TRANSFER_CHANNELS, type TransfersApi } from '../shared/branches';
import { DINING_CHANNELS, type DiningApi } from '../shared/dining';
import { CUT_TICKET_CHANNELS, type CutTicketApi } from '../shared/cut-ticket';
import { ACCOUNT_CHANNELS, type AccountsApi, type LayawaysApi } from '../shared/accounts';
import { CLUB_CHANNELS, type ClubApi } from '../shared/club';
import { CLOUD_CHANNELS, type CloudApi } from '../shared/cloud-link';
import { CUSTOMER_CHANNELS, type CustomersApi } from '../shared/customers';
import type { PricingApi } from '../shared/pricing';
import type { ProductAdminApi } from '../shared/product-admin';
import { TOOLS_CHANNELS, type ToolsApi } from '../shared/register-tools';
import { EQUIVALENCE_CHANNELS, type EquivalenceApi } from '../shared/catalog-equivalence';
import { LINK_REVIEW_CHANNELS, type CatalogLinkReviewApi } from '../shared/catalog-link-review';
import { SUPPLIER_CATALOG_CHANNELS, type SupplierCatalogApi } from '../shared/supplier-catalog';
import { PURCHASING_CHANNELS, type PurchasingApi } from '../shared/supplier-order';
import { RECEIVING_CHANNELS, type ReceivingApi } from '../shared/fast-receiving';
import { ORDER_REVIEW_CHANNELS, type OrderReviewApi } from '../shared/order-review';

const posApi: PosApi & PricingApi & ProductAdminApi & DashboardApi = {
  getAppInfo: () => ipcRenderer.invoke(IPC_CHANNELS.getAppInfo),
  getAuthState: () => ipcRenderer.invoke(IPC_CHANNELS.getAuthState),
  setupOwner: (request) => ipcRenderer.invoke(IPC_CHANNELS.setupOwner, request),
  login: (request) => ipcRenderer.invoke(IPC_CHANNELS.login, request),
  logout: () => ipcRenderer.invoke(IPC_CHANNELS.logout),
  createUser: (request) => ipcRenderer.invoke(IPC_CHANNELS.createUser, request),
  importCatalog: () => ipcRenderer.invoke(IPC_CHANNELS.importCatalog),
  getBackupStatus: () => ipcRenderer.invoke(IPC_CHANNELS.getBackupStatus),
  configureBackup: (request) => ipcRenderer.invoke(IPC_CHANNELS.configureBackup, request),
  backupNow: () => ipcRenderer.invoke(IPC_CHANNELS.backupNow),
  restoreBackup: (request) => ipcRenderer.invoke(IPC_CHANNELS.restoreBackup, request),
  getKardex: (productId) => ipcRenderer.invoke(IPC_CHANNELS.getKardex, productId),
  adjustStock: (request) => ipcRenderer.invoke(IPC_CHANNELS.adjustStock, request),
  checkLedger: () => ipcRenderer.invoke(IPC_CHANNELS.checkLedger),
  getDailyReport: (date) => ipcRenderer.invoke(IPC_CHANNELS.getDailyReport, date),
  findReturnableSale: (folio) => ipcRenderer.invoke(IPC_CHANNELS.findReturnableSale, folio),
  createReturn: (request) => ipcRenderer.invoke(IPC_CHANNELS.createReturn, request),
  getCashStatus: () => ipcRenderer.invoke(IPC_CHANNELS.getCashStatus),
  openCashSession: (request) => ipcRenderer.invoke(IPC_CHANNELS.openCashSession, request),
  recordCashMovement: (request) => ipcRenderer.invoke(IPC_CHANNELS.recordCashMovement, request),
  closeCashSession: (request) => ipcRenderer.invoke(IPC_CHANNELS.closeCashSession, request),
  setWithdrawalLimit: (request) => ipcRenderer.invoke(IPC_CHANNELS.setWithdrawalLimit, request),
  findProductByCode: (code) => ipcRenderer.invoke(IPC_CHANNELS.findProductByCode, code),
  searchProducts: (text) => ipcRenderer.invoke(IPC_CHANNELS.searchProducts, text),
  getPriceInfo: (productId) => ipcRenderer.invoke(IPC_CHANNELS.getPriceInfo, productId),
  changePrice: (request) => ipcRenderer.invoke(IPC_CHANNELS.changePrice, request),
  createProduct: (request) => ipcRenderer.invoke(IPC_CHANNELS.createProduct, request),
  findProducts: (text) => ipcRenderer.invoke(IPC_CHANNELS.findProducts, text),
  getProductDetail: (productId) => ipcRenderer.invoke(IPC_CHANNELS.getProductDetail, productId),
  updateProduct: (request) => ipcRenderer.invoke(IPC_CHANNELS.updateProduct, request),
  listGivenUpProducts: (ownerPin) => ipcRenderer.invoke(IPC_CHANNELS.listGivenUpProducts, ownerPin),
  previewReactivation: (productId) => ipcRenderer.invoke(IPC_CHANNELS.previewReactivation, productId),
  reactivateProduct: (request) => ipcRenderer.invoke(IPC_CHANNELS.reactivateProduct, request),
  listPackagings: (productId) => ipcRenderer.invoke(IPC_CHANNELS.listPackagings, productId),
  savePackaging: (request) => ipcRenderer.invoke(IPC_CHANNELS.savePackaging, request),
  removePackaging: (request) => ipcRenderer.invoke(IPC_CHANNELS.removePackaging, request),
  listMissingCosts: () => ipcRenderer.invoke(IPC_CHANNELS.listMissingCosts),
  getDashboard: (request) => ipcRenderer.invoke(DASHBOARD_CHANNELS.getDashboard, request),
  exportDashboard: (request, format) => ipcRenderer.invoke(DASHBOARD_CHANNELS.exportDashboard, { request, format }),
  getIncomeStatement: (request) => ipcRenderer.invoke(DASHBOARD_CHANNELS.getIncomeStatement, request),
  exportIncomeStatement: (request, format) => ipcRenderer.invoke(DASHBOARD_CHANNELS.exportIncomeStatement, { request, format }),
  exportBusinessReport: (request) => ipcRenderer.invoke(DASHBOARD_CHANNELS.exportBusinessReport, request),
  getDaySales: (request) => ipcRenderer.invoke(DAY_SALES_CHANNELS.getDaySales, request),
  exportDaySales: (request, format) => ipcRenderer.invoke(DAY_SALES_CHANNELS.exportDaySales, { request, format }),
  getAppearance: () => ipcRenderer.invoke(IPC_CHANNELS.getAppearance),
  saveAppearance: (appearance) => ipcRenderer.invoke(IPC_CHANNELS.saveAppearance, appearance),
  savePendingSale: (request) => ipcRenderer.invoke(IPC_CHANNELS.savePendingSale, request),
  checkoutSale: (request) => ipcRenderer.invoke(IPC_CHANNELS.checkoutSale, request),
  reprintLastTicket: () => ipcRenderer.invoke(IPC_CHANNELS.reprintLastTicket),
  peekCardFolio: () => ipcRenderer.invoke(IPC_CHANNELS.peekCardFolio),
  printSaleTicket: (saleId) => ipcRenderer.invoke(IPC_CHANNELS.printSaleTicket, saleId),
  listPendingSales: () => ipcRenderer.invoke(IPC_CHANNELS.listPendingSales),
  listPromotionRules: () => ipcRenderer.invoke(IPC_CHANNELS.listPromotionRules),
  claimCoupon: (request) => ipcRenderer.invoke(IPC_CHANNELS.claimCoupon, request),
  releaseCoupon: (redemptionId) => ipcRenderer.invoke(IPC_CHANNELS.releaseCoupon, redemptionId),
  confirmPendingSale: (request) => ipcRenderer.invoke(IPC_CHANNELS.confirmPendingSale, request),
  cancelPendingSale: (saleId) => ipcRenderer.invoke(IPC_CHANNELS.cancelPendingSale, saleId),
};

/** The suppliers and the purchase orders (E1-44). They are a bridge of their own, so the register bridge above stays as it was. */
/** The order-day review (E1-70). A bridge of its own, so the screens that only order do not see it. */
const orderReviewApi: OrderReviewApi = {
  orderReviewStatus: () => ipcRenderer.invoke(ORDER_REVIEW_CHANNELS.status),
  orderReviewSheet: () => ipcRenderer.invoke(ORDER_REVIEW_CHANNELS.sheet),
  answerOrderReview: (request) => ipcRenderer.invoke(ORDER_REVIEW_CHANNELS.answer, request),
  finishOrderReview: (day) => ipcRenderer.invoke(ORDER_REVIEW_CHANNELS.finish, day),
  saveOrderReviewSchedule: (request) => ipcRenderer.invoke(ORDER_REVIEW_CHANNELS.saveSchedule, request),
};

const purchasingApi: PurchasingApi = {
  listSuppliers: (includeInactive) => ipcRenderer.invoke(PURCHASING_CHANNELS.listSuppliers, includeInactive),
  saveSupplier: (request) => ipcRenderer.invoke(PURCHASING_CHANNELS.saveSupplier, request),
  getSupplierLinks: (productId) => ipcRenderer.invoke(PURCHASING_CHANNELS.getSupplierLinks, productId),
  setSupplierCodes: (request) => ipcRenderer.invoke(PURCHASING_CHANNELS.setSupplierCodes, request),
  changeSupplierLink: (request) => ipcRenderer.invoke(PURCHASING_CHANNELS.changeSupplierLink, request),
  findDraftsWithProduct: (ref) => ipcRenderer.invoke(PURCHASING_CHANNELS.findDraftsWithProduct, ref),
  unlinkSupplier: (request) => ipcRenderer.invoke(PURCHASING_CHANNELS.unlinkSupplier, request),
  searchOrderProducts: (request) => ipcRenderer.invoke(PURCHASING_CHANNELS.searchOrderProducts, request),
  suggestOrderProducts: (supplierId) => ipcRenderer.invoke(PURCHASING_CHANNELS.suggestOrderProducts, supplierId),
  setReorderLevel: (request) => ipcRenderer.invoke(PURCHASING_CHANNELS.setReorderLevel, request),
  listOrders: () => ipcRenderer.invoke(PURCHASING_CHANNELS.listOrders),
  getOrder: (orderId) => ipcRenderer.invoke(PURCHASING_CHANNELS.getOrder, orderId),
  saveOrder: (request) => ipcRenderer.invoke(PURCHASING_CHANNELS.saveOrder, request),
  markOrderSent: (request) => ipcRenderer.invoke(PURCHASING_CHANNELS.markOrderSent, request),
  discardOrder: (request) => ipcRenderer.invoke(PURCHASING_CHANNELS.discardOrder, request),
  exportOrder: (request) => ipcRenderer.invoke(PURCHASING_CHANNELS.exportOrder, request),
  revealFile: (path) => ipcRenderer.invoke(PURCHASING_CHANNELS.revealFile, path),
  orderMore: (request) => ipcRenderer.invoke(PURCHASING_CHANNELS.orderMore, request),
  reorderReport: () => ipcRenderer.invoke(PURCHASING_CHANNELS.reorderReport),
  reorderLevelOf: (productId) => ipcRenderer.invoke(PURCHASING_CHANNELS.reorderLevelOf, productId),
  createSuggestedOrders: (request) => ipcRenderer.invoke(PURCHASING_CHANNELS.createSuggestedOrders, request),
  receivingSheet: (orderId) => ipcRenderer.invoke(PURCHASING_CHANNELS.receivingSheet, orderId),
  recordReceipt: (request) => ipcRenderer.invoke(PURCHASING_CHANNELS.recordReceipt, request),
  payablesReport: () => ipcRenderer.invoke(PURCHASING_CHANNELS.payablesReport),
  supplierStatement: (supplierId) => ipcRenderer.invoke(PURCHASING_CHANNELS.supplierStatement, supplierId),
  paySupplier: (request) => ipcRenderer.invoke(PURCHASING_CHANNELS.paySupplier, request),
  startCount: (request) => ipcRenderer.invoke(PURCHASING_CHANNELS.startCount, request),
  openCounts: () => ipcRenderer.invoke(PURCHASING_CHANNELS.openCounts),
  countSheet: (countId) => ipcRenderer.invoke(PURCHASING_CHANNELS.countSheet, countId),
  saveCount: (request) => ipcRenderer.invoke(PURCHASING_CHANNELS.saveCount, request),
  countReview: (countId) => ipcRenderer.invoke(PURCHASING_CHANNELS.countReview, countId),
  approveCount: (request) => ipcRenderer.invoke(PURCHASING_CHANNELS.approveCount, request),
  discardCount: (request) => ipcRenderer.invoke(PURCHASING_CHANNELS.discardCount, request),
  levelSheet: (request) => ipcRenderer.invoke(PURCHASING_CHANNELS.levelSheet, request),
  setReorderLevels: (request) => ipcRenderer.invoke(PURCHASING_CHANNELS.setReorderLevels, request),
};

/** The log of what customers ask for and the store does not carry (E1-49). */
const receivingApi: ReceivingApi = {
  openOrders: (supplierId) => ipcRenderer.invoke(RECEIVING_CHANNELS.openOrders, supplierId),
  listDrafts: () => ipcRenderer.invoke(RECEIVING_CHANNELS.listDrafts),
  getDraft: (draftId) => ipcRenderer.invoke(RECEIVING_CHANNELS.getDraft, draftId),
  start: (request) => ipcRenderer.invoke(RECEIVING_CHANNELS.start, request),
  lookup: (request) => ipcRenderer.invoke(RECEIVING_CHANNELS.lookup, request),
  saveDraft: (request) => ipcRenderer.invoke(RECEIVING_CHANNELS.saveDraft, request),
  discardDraft: (draftId) => ipcRenderer.invoke(RECEIVING_CHANNELS.discardDraft, draftId),
  linkCode: (request) => ipcRenderer.invoke(RECEIVING_CHANNELS.linkCode, request),
  finish: (request) => ipcRenderer.invoke(RECEIVING_CHANNELS.finish, request),
};

const missingApi: MissingItemsApi = {
  record: (request) => ipcRenderer.invoke(MISSING_CHANNELS.record, request),
  report: (period) => ipcRenderer.invoke(MISSING_CHANNELS.report, period),
  resolve: (request) => ipcRenderer.invoke(MISSING_CHANNELS.resolve, request),
  editNotes: (request) => ipcRenderer.invoke(MISSING_CHANNELS.editNotes, request),
  remove: (key) => ipcRenderer.invoke(MISSING_CHANNELS.remove, key),
  exportPdf: (period) => ipcRenderer.invoke(MISSING_CHANNELS.exportPdf, period),
};

/** The customers of the store (F2-04, F2-05). */
const customersApi: CustomersApi = {
  search: (query, includeInactive) => ipcRenderer.invoke(CUSTOMER_CHANNELS.search, { query, includeInactive }),
  summary: (customerId) => ipcRenderer.invoke(CUSTOMER_CHANNELS.summary, customerId),
  read: (request) => ipcRenderer.invoke(CUSTOMER_CHANNELS.read, request),
  save: (request) => ipcRenderer.invoke(CUSTOMER_CHANNELS.save, request),
  erase: (request) => ipcRenderer.invoke(CUSTOMER_CHANNELS.erase, request),
};

/** The accounts of the customers who buy on credit (F2-09, F2-10). */
const accountsApi: AccountsApi = {
  summary: (customerId) => ipcRenderer.invoke(ACCOUNT_CHANNELS.summary, customerId),
  statement: (customerId) => ipcRenderer.invoke(ACCOUNT_CHANNELS.statement, customerId),
  aging: () => ipcRenderer.invoke(ACCOUNT_CHANNELS.aging),
  recordPayment: (request) => ipcRenderer.invoke(ACCOUNT_CHANNELS.recordPayment, request),
  setLimit: (request) => ipcRenderer.invoke(ACCOUNT_CHANNELS.setLimit, request),
  printStatement: (customerId) => ipcRenderer.invoke(ACCOUNT_CHANNELS.printStatement, customerId),
};

/** The tradesmen club: lists, members and points (F2-06). */
const clubApi: ClubApi = {
  settings: () => ipcRenderer.invoke(CLUB_CHANNELS.settings),
  saveSettings: (request) => ipcRenderer.invoke(CLUB_CHANNELS.saveSettings, request),
  priceLists: () => ipcRenderer.invoke(CLUB_CHANNELS.priceLists),
  savePriceList: (request) => ipcRenderer.invoke(CLUB_CHANNELS.savePriceList, request),
  members: () => ipcRenderer.invoke(CLUB_CHANNELS.members),
  saveMember: (request) => ipcRenderer.invoke(CLUB_CHANNELS.saveMember, request),
  summary: (customerId) => ipcRenderer.invoke(CLUB_CHANNELS.summary, customerId),
  pricesFor: (customerId, productIds) => ipcRenderer.invoke(CLUB_CHANNELS.pricesFor, { customerId, productIds }),
  redeemOptions: (saleId) => ipcRenderer.invoke(CLUB_CHANNELS.redeemOptions, saleId),
  report: () => ipcRenderer.invoke(CLUB_CHANNELS.report),
};

/** The layaways (F2-08). */
const layawaysApi: LayawaysApi = {
  list: (includeClosed) => ipcRenderer.invoke(ACCOUNT_CHANNELS.listLayaways, includeClosed),
  create: (request) => ipcRenderer.invoke(ACCOUNT_CHANNELS.createLayaway, request),
  pay: (request) => ipcRenderer.invoke(ACCOUNT_CHANNELS.payLayaway, request),
  deliver: (layawayId) => ipcRenderer.invoke(ACCOUNT_CHANNELS.deliverLayaway, layawayId),
  cancel: (request) => ipcRenderer.invoke(ACCOUNT_CHANNELS.cancelLayaway, request),
  extend: (request) => ipcRenderer.invoke(ACCOUNT_CHANNELS.extendLayaway, request),
};

/** The quotes of the store (F2-07). */
const quotesApi: QuotesApi = {
  list: (search) => ipcRenderer.invoke(QUOTE_CHANNELS.list, search),
  get: (quoteId) => ipcRenderer.invoke(QUOTE_CHANNELS.get, quoteId),
  save: (request) => ipcRenderer.invoke(QUOTE_CHANNELS.save, request),
  cancel: (request) => ipcRenderer.invoke(QUOTE_CHANNELS.cancel, request),
  preview: (quoteId) => ipcRenderer.invoke(QUOTE_CHANNELS.preview, quoteId),
  print: (quoteId) => ipcRenderer.invoke(QUOTE_CHANNELS.print, quoteId),
  prepareConversion: (quoteId) => ipcRenderer.invoke(QUOTE_CHANNELS.prepareConversion, quoteId),
  markConverted: (request) => ipcRenderer.invoke(QUOTE_CHANNELS.markConverted, request),
};

/** The repair orders of the workshop (F2-17, F2-19), their spare parts (F2-22), their delivery (F2-23, F2-23b) and warranty claims (F2-25). */
const repairsApi: RepairsApi = {
  list: (search) => ipcRenderer.invoke(REPAIR_CHANNELS.list, search),
  get: (orderId) => ipcRenderer.invoke(REPAIR_CHANNELS.get, orderId),
  create: (request) => ipcRenderer.invoke(REPAIR_CHANNELS.create, request),
  changeStatus: (request) => ipcRenderer.invoke(REPAIR_CHANNELS.changeStatus, request),
  preview: (orderId) => ipcRenderer.invoke(REPAIR_CHANNELS.preview, orderId),
  print: (orderId) => ipcRenderer.invoke(REPAIR_CHANNELS.print, orderId),
  usePart: (request) => ipcRenderer.invoke(REPAIR_CHANNELS.usePart, request),
  deliver: (request) => ipcRenderer.invoke(REPAIR_CHANNELS.deliver, request),
  claimWarranty: (request) => ipcRenderer.invoke(REPAIR_CHANNELS.claimWarranty, request),
  peekCardFolio: () => ipcRenderer.invoke(REPAIR_CHANNELS.peekCardFolio),
};

/** The photos a register takes when it receives a device (F2-18, ADR 0164). */
const repairPhotosApi: RepairPhotosApi = {
  list: (orderId) => ipcRenderer.invoke(REPAIR_PHOTO_CHANNELS.list, orderId),
  add: (request) => ipcRenderer.invoke(REPAIR_PHOTO_CHANNELS.add, request),
  read: (photoId) => ipcRenderer.invoke(REPAIR_PHOTO_CHANNELS.read, photoId),
};

/** The lots, the serials and the products for adults (F4-16, F4-17, F4-20). */
const transfersApi: TransfersApi = {
  overview: () => ipcRenderer.invoke(TRANSFER_CHANNELS.overview),
  send: (request) => ipcRenderer.invoke(TRANSFER_CHANNELS.send, request),
  receive: (request) => ipcRenderer.invoke(TRANSFER_CHANNELS.receive, request),
  incomingCount: () => ipcRenderer.invoke(TRANSFER_CHANNELS.incomingCount),
};

/** The tables and the kitchen tickets of a restaurant (F4-19, ADR 0158). */
const diningApi: DiningApi = {
  overview: () => ipcRenderer.invoke(DINING_CHANNELS.overview),
  check: (orderId) => ipcRenderer.invoke(DINING_CHANNELS.check, orderId),
  open: (request) => ipcRenderer.invoke(DINING_CHANNELS.open, request),
  addLine: (request) => ipcRenderer.invoke(DINING_CHANNELS.addLine, request),
  removeLine: (request) => ipcRenderer.invoke(DINING_CHANNELS.removeLine, request),
  voidLine: (request) => ipcRenderer.invoke(DINING_CHANNELS.voidLine, request),
  splitLine: (request) => ipcRenderer.invoke(DINING_CHANNELS.splitLine, request),
  sendToKitchen: (orderId) => ipcRenderer.invoke(DINING_CHANNELS.sendToKitchen, orderId),
  move: (request) => ipcRenderer.invoke(DINING_CHANNELS.move, request),
  merge: (request) => ipcRenderer.invoke(DINING_CHANNELS.merge, request),
  cancel: (orderId) => ipcRenderer.invoke(DINING_CHANNELS.cancel, orderId),
  prepareCharge: (request) => ipcRenderer.invoke(DINING_CHANNELS.prepareCharge, request),
  setStationPrinter: (request) => ipcRenderer.invoke(DINING_CHANNELS.setStationPrinter, request),
  pharmacyEnabled: () => ipcRenderer.invoke(DINING_CHANNELS.pharmacyEnabled),
};

const traceabilityApi: TraceabilityApi = {
  controlsOf: (productId) => ipcRenderer.invoke(TRACEABILITY_CHANNELS.controlsOf, productId),
  setControls: (request) => ipcRenderer.invoke(TRACEABILITY_CHANNELS.setControls, request),
  registerStock: (request) => ipcRenderer.invoke(TRACEABILITY_CHANNELS.registerStock, request),
  lotsOf: (productId) => ipcRenderer.invoke(TRACEABILITY_CHANNELS.lotsOf, productId),
  checkSerial: (productId, serialNumber) => ipcRenderer.invoke(TRACEABILITY_CHANNELS.checkSerial, { productId, serialNumber }),
  expiryAlerts: () => ipcRenderer.invoke(TRACEABILITY_CHANNELS.expiryAlerts),
  writeOffLot: (request) => ipcRenderer.invoke(TRACEABILITY_CHANNELS.writeOffLot, request),
  traceSerial: (serialNumber) => ipcRenderer.invoke(TRACEABILITY_CHANNELS.traceSerial, serialNumber),
};

/** The ticket of each cash cut (E1-69). */
const cutTicketApi: CutTicketApi = {
  getSettings: () => ipcRenderer.invoke(CUT_TICKET_CHANNELS.getSettings),
  saveSettings: (settings) => ipcRenderer.invoke(CUT_TICKET_CHANNELS.saveSettings, settings),
  listCuts: () => ipcRenderer.invoke(CUT_TICKET_CHANNELS.listCuts),
  preview: (cutId) => ipcRenderer.invoke(CUT_TICKET_CHANNELS.preview, cutId),
  print: (cutId) => ipcRenderer.invoke(CUT_TICKET_CHANNELS.print, cutId),
  savePdf: (cutId) => ipcRenderer.invoke(CUT_TICKET_CHANNELS.savePdf, cutId),
  detail: (cutId) => ipcRenderer.invoke(CUT_TICKET_CHANNELS.detail, cutId),
  revise: (request) => ipcRenderer.invoke(CUT_TICKET_CHANNELS.revise, request),
};

/** The operating expenses of the business (E1-56). */
const expensesApi: ExpensesApi = {
  record: (request) => ipcRenderer.invoke(EXPENSE_CHANNELS.record, request),
  list: (request) => ipcRenderer.invoke(EXPENSE_CHANNELS.list, request),
  void: (request) => ipcRenderer.invoke(EXPENSE_CHANNELS.void, request),
  saveConcepts: (request) => ipcRenderer.invoke(EXPENSE_CHANNELS.saveConcepts, request),
};

/** The keys, the ticket, the printer and the list of sales. A bridge of their own, like the purchase orders. */
const toolsApi: ToolsApi = {
  getKeymap: () => ipcRenderer.invoke(TOOLS_CHANNELS.getKeymap),
  saveKeymap: (keymap) => ipcRenderer.invoke(TOOLS_CHANNELS.saveKeymap, keymap),
  getTicketDesign: () => ipcRenderer.invoke(TOOLS_CHANNELS.getTicketDesign),
  saveTicketDesign: (design) => ipcRenderer.invoke(TOOLS_CHANNELS.saveTicketDesign, design),
  previewTicket: (design) => ipcRenderer.invoke(TOOLS_CHANNELS.previewTicket, design),
  getPrinter: () => ipcRenderer.invoke(TOOLS_CHANNELS.getPrinter),
  savePrinter: (share) => ipcRenderer.invoke(TOOLS_CHANNELS.savePrinter, share),
  testPrint: () => ipcRenderer.invoke(TOOLS_CHANNELS.testPrint),
  getCardFolio: () => ipcRenderer.invoke(TOOLS_CHANNELS.getCardFolio),
  saveCardFolioPrefix: (prefix) => ipcRenderer.invoke(TOOLS_CHANNELS.saveCardFolioPrefix, prefix),
  listRecentSales: (text) => ipcRenderer.invoke(TOOLS_CHANNELS.listRecentSales, text),
  recordSaleCancelled: (request) => ipcRenderer.invoke(TOOLS_CHANNELS.recordSaleCancelled, request),
  saleDayMoveOptions: (saleId) => ipcRenderer.invoke(TOOLS_CHANNELS.saleDayMoveOptions, saleId),
  moveSaleDay: (request) => ipcRenderer.invoke(TOOLS_CHANNELS.moveSaleDay, request),
};

/** Saves the whole catalog as a file (E1-55). A bridge of its own, like the log of missing items. */
const catalogExportApi: CatalogExportApi = {
  exportCatalog: (request) => ipcRenderer.invoke(CATALOG_EXPORT_CHANNELS.exportCatalog, request),
};

/** The equivalent products across supplier catalogs (E1-63), inside the bridge of the price lists. */
const equivalenceApi: EquivalenceApi = {
  proposeEquivalences: (text) => ipcRenderer.invoke(EQUIVALENCE_CHANNELS.proposeEquivalences, text),
  askAiForEquivalences: (text) => ipcRenderer.invoke(EQUIVALENCE_CHANNELS.askAiForEquivalences, text),
  aiAvailable: () => ipcRenderer.invoke(EQUIVALENCE_CHANNELS.aiAvailable),
  approveEquivalence: (request) => ipcRenderer.invoke(EQUIVALENCE_CHANNELS.approveEquivalence, request),
  rejectEquivalence: (itemIds) => ipcRenderer.invoke(EQUIVALENCE_CHANNELS.rejectEquivalence, itemIds),
  listEquivalenceGroups: (text) => ipcRenderer.invoke(EQUIVALENCE_CHANNELS.listEquivalenceGroups, text),
  removeFromEquivalence: (request) => ipcRenderer.invoke(EQUIVALENCE_CHANNELS.removeFromEquivalence, request),
  listSynonyms: () => ipcRenderer.invoke(EQUIVALENCE_CHANNELS.listSynonyms),
  addSynonym: (synonym) => ipcRenderer.invoke(EQUIVALENCE_CHANNELS.addSynonym, synonym),
  removeSynonym: (term) => ipcRenderer.invoke(EQUIVALENCE_CHANNELS.removeSynonym, term),
};

/** The review of the products that already exist against the price lists (E1-79), inside the bridge of the price lists. */
const linkReviewApi: CatalogLinkReviewApi = {
  listLinkCandidates: () => ipcRenderer.invoke(LINK_REVIEW_CHANNELS.listLinkCandidates),
  applyLinks: (request) => ipcRenderer.invoke(LINK_REVIEW_CHANNELS.applyLinks, request),
  dismissLinkCandidates: (request) => ipcRenderer.invoke(LINK_REVIEW_CHANNELS.dismissLinkCandidates, request),
  linkReviewNotice: () => ipcRenderer.invoke(LINK_REVIEW_CHANNELS.linkReviewNotice),
  markLinkReviewOffered: () => ipcRenderer.invoke(LINK_REVIEW_CHANNELS.markLinkReviewOffered),
};

const supplierCatalogApi: SupplierCatalogApi = {
  pickPriceList: (supplierId) => ipcRenderer.invoke(SUPPLIER_CATALOG_CHANNELS.pickPriceList, supplierId),
  importPriceList: (request) => ipcRenderer.invoke(SUPPLIER_CATALOG_CHANNELS.importPriceList, request),
  priceListSummary: (supplierId) => ipcRenderer.invoke(SUPPLIER_CATALOG_CHANNELS.priceListSummary, supplierId),
  listCatalogItems: (request) => ipcRenderer.invoke(SUPPLIER_CATALOG_CHANNELS.listCatalogItems, request),
  linkCatalogItem: (request) => ipcRenderer.invoke(SUPPLIER_CATALOG_CHANNELS.linkCatalogItem, request),
  compareItems: (text) => ipcRenderer.invoke(SUPPLIER_CATALOG_CHANNELS.compareItems, text),
  confirmCart: (request) => ipcRenderer.invoke(SUPPLIER_CATALOG_CHANNELS.confirmCart, request),
  exportCartPdf: (request) => ipcRenderer.invoke(SUPPLIER_CATALOG_CHANNELS.exportCartPdf, request),
  findCodeMatches: (code) => ipcRenderer.invoke(SUPPLIER_CATALOG_CHANNELS.findCodeMatches, code),
  equivalences: equivalenceApi,
  linkReview: linkReviewApi,
};

/** «Conectar a la nube» (E1-82): only the status and the key cross; the credential stays in main. */
const cloudApi: CloudApi = {
  cloudStatus: () => ipcRenderer.invoke(CLOUD_CHANNELS.cloudStatus),
  connectCloud: (request) => ipcRenderer.invoke(CLOUD_CHANNELS.connectCloud, request),
  disconnectCloud: () => ipcRenderer.invoke(CLOUD_CHANNELS.disconnectCloud),
};

/** Closing the register with the cash still open (E1-54). The screen only hears about it and answers; main decides. */
const exitApi: ExitApi = {
  onExitRequested: (listener) => {
    const handler = (): void => listener();
    ipcRenderer.on(EXIT_CHANNELS.requested, handler);
    return () => {
      ipcRenderer.removeListener(EXIT_CHANNELS.requested, handler);
    };
  },
  answerExit: (answer) => ipcRenderer.invoke(EXIT_CHANNELS.answer, answer),
};

contextBridge.exposeInMainWorld('pos', posApi);
contextBridge.exposeInMainWorld('supplierCatalog', supplierCatalogApi);
contextBridge.exposeInMainWorld('exit', exitApi);
contextBridge.exposeInMainWorld('tools', toolsApi);
contextBridge.exposeInMainWorld('purchasing', purchasingApi);
contextBridge.exposeInMainWorld('receiving', receivingApi);
contextBridge.exposeInMainWorld('orderReview', orderReviewApi);
contextBridge.exposeInMainWorld('missing', missingApi);
contextBridge.exposeInMainWorld('catalogExport', catalogExportApi);
contextBridge.exposeInMainWorld('expenses', expensesApi);
contextBridge.exposeInMainWorld('quotes', quotesApi);
contextBridge.exposeInMainWorld('repairs', repairsApi);
contextBridge.exposeInMainWorld('repairPhotos', repairPhotosApi);
contextBridge.exposeInMainWorld('traceability', traceabilityApi);
contextBridge.exposeInMainWorld('transfers', transfersApi);
contextBridge.exposeInMainWorld('dining', diningApi);
contextBridge.exposeInMainWorld('cutTicket', cutTicketApi);
contextBridge.exposeInMainWorld('customers', customersApi);
contextBridge.exposeInMainWorld('accounts', accountsApi);
contextBridge.exposeInMainWorld('layaways', layawaysApi);
contextBridge.exposeInMainWorld('club', clubApi);
contextBridge.exposeInMainWorld('cloud', cloudApi);
