import { app, ipcMain } from 'electron';

import { isAppearance } from '../shared/appearance';
import type { LoginResult, UserSummary } from '../shared/auth';
import type { BackupOutcome, BackupStatus, ImportOutcome, RestoreOutcome } from '../shared/admin-api';
import type { AdjustStockResult, Kardex, LedgerCheck } from '../shared/inventory-api';
import type { ChangePriceResult, PriceInfo } from '../shared/pricing';
import type {
  CreateProductResult,
  GivenUpListResult,
  ProductPanelDetail,
  ProductSummary,
  ReactivateProductResult,
  ReactivationPreview,
  UpdateProductResult,
} from '../shared/product-admin';
import { DASHBOARD_CHANNELS, type DashboardResult, type ExportResult } from '../shared/dashboard-api';
import type { DailyReport } from '../shared/report-api';
import type { FindReturnableResult, ReturnResult } from '../shared/returns-api';
import type { CashMovementResult, CashStatus, CloseCashResult, OpenCashResult } from '../shared/cash-api';
import {
  IPC_CHANNELS,
  MAX_LOOKUP_TEXT_LENGTH,
  type AppInfo,
  type AuthState,
  type CatalogProduct,
  type CheckoutSaleResult,
  type PendingSale,
  type PrintTicketResult,
  type ReprintResult,
  type SavePendingSaleResult,
  type ClaimCouponResult,
} from '../shared/pos-api';
import { parseCreateUserRequest, parseLoginRequest, parseSetupRequest } from './auth/auth-request';
import { parsePassphraseRequest } from './admin/admin-request';
import type { AdminActions } from './admin/admin-actions';
import type { CloudLink } from './sync/cloud-link';
import { registerCloudHandlers } from './sync/cloud-ipc';
import type { AuthService } from './auth/auth-service';
import { parseCloseRequest, parseLimitRequest, parseMovementRequest, parseOpenRequest } from './cash/cash-request';
import type { CashService } from './cash/cash-service';
import { parseAdjustStockRequest, parseProductId } from './inventory/inventory-request';
import type { InventoryService } from './inventory/inventory-service';
import { parseChangePriceRequest } from './pricing/price-request';
import { parseNewProductRequest, parseOwnerPin, parseReactivateProductRequest, parseRemovePackagingRequest, parseSavePackagingRequest, parseUpdateProductRequest } from './products/product-request';
import type { PackagingService } from './products/packaging-service';
import type { ProductPackaging, RemovePackagingResult, SavePackagingResult } from '../shared/packaging';
import type { ProductService } from './products/product-service';
import type { PriceChangeService } from './pricing/price-change-service';
import type { StatementResult } from '../shared/income-statement';
import type { ExpenseBook } from './expenses/expense-book';
import { registerExpenseHandlers } from './expenses/expenses-ipc';
import { parseBusinessReportRequest, parseDashboardRequest, parseExportFormat, parseStatementRequest } from './reports/dashboard-request';
import type { DashboardExporter } from './reports/dashboard-exporter';
import { registerDaySalesHandlers, type DaySalesExporter } from './reports/day-sales-ipc';
import type { DaySalesService } from './reports/day-sales-service';
import type { ReportExporter } from './business-report/report-exporter';
import type { DashboardService } from './reports/dashboard-service';
import { requireDayText } from './reports/report-request';
import type { ReportService } from './reports/report-service';
import { parseFolioText, parseReturnRequest } from './returns/return-request';
import type { ReturnService } from './returns/return-service';
import { parseClaimCouponRequest, parseCouponRedemptionId, parsePaymentRequest, parsePendingSaleRequest, parseSaleId } from './checkout/pending-sale-request';
import type { CouponDesk } from './promotions/coupon-desk';
import type { PendingSales } from './checkout/pending-sales';
import type { SalePayments } from './checkout/sale-payments';
import type { AppearanceStore } from './local-store/appearance-store';
import type { ProductCatalog } from './local-store/product-catalog';
import { registerCatalogExportHandlers } from './catalog-export/catalog-export-ipc';
import type { CatalogExporter } from './catalog-export/catalog-exporter';
import type { MissingCostProduct } from '../shared/missing-costs';
import type { MissingCostReader } from './products/missing-cost-reader';
import { registerMissingItemsHandlers, type MissingItemsServices } from './missing/missing-items-ipc';
import { registerQuoteHandlers, type QuoteServices } from './quotes/quotes-ipc';
import { registerRepairHandlers, type RepairServices } from './repairs/repairs-ipc';
import type { TransferBook } from './branches/transfer-book';
import { registerTransferHandlers } from './branches/transfers-ipc';
import type { DiningBook } from './dining/dining-book';
import { registerDiningHandlers } from './dining/dining-ipc';
import type { TraceabilityBook } from './traceability/traceability-book';
import { registerTraceabilityHandlers } from './traceability/traceability-ipc';
import { registerCutTicketHandlers, type CutTicketServices } from './cash/cut-ticket-ipc';
import type { CustomerBook } from './customers/customer-book';
import { registerCustomerHandlers } from './customers/customers-ipc';
import type { ClubBook } from './club/club-book';
import { registerClubHandlers } from './club/club-ipc';
import { registerAccountHandlers, type AccountServices } from './layaways/accounts-ipc';
import { registerFastReceivingHandlers } from './purchasing/fast-receiving-ipc';
import type { PromotionRuleRecord } from '../shared/promotions';
import type { FastReceivingService } from './purchasing/fast-receiving-service';
import { registerPurchasingHandlers, type PurchasingServices } from './purchasing/purchasing-ipc';
import { registerSupplierCatalogHandlers, type SupplierCatalogServices } from './purchasing/supplier-catalog-ipc';
import { registerToolsHandlers, type ToolsServices } from './tools/tools-ipc';
import { assertTrustedSender } from './trusted-url';

const SEARCH_RESULT_LIMIT = 20;

/** What the handlers answer with. */
export interface IpcServices {
  readonly auth: AuthService;
  readonly cash: CashService;
  readonly returns: ReturnService;
  readonly admin: AdminActions;
  readonly inventory: InventoryService;
  readonly reports: ReportService;
  readonly dashboard: DashboardService;
  readonly dashboardExporter: DashboardExporter;
  /** «Ventas del día» of «Resumen» and its files (E1-68). */
  readonly daySales: { readonly service: DaySalesService; readonly exporter: DaySalesExporter };
  readonly catalog: ProductCatalog;
  readonly prices: PriceChangeService;
  readonly products: ProductService;
  /** The packagings of the products (E1-71). Without it, the register offers none. */
  readonly packagings?: PackagingService;
  /** The products without cost, for the walk-through that fills it (E1-76). Without it, the register offers none. */
  readonly missingCosts?: MissingCostReader;
  readonly appearance: AppearanceStore;
  readonly pendingSales: PendingSales;
  /** The coupons of the sales on the screen (F3-15); absent in tests that do not use them. */
  readonly coupons?: Pick<CouponDesk, 'claim' | 'release'>;
  readonly salePayments: SalePayments;
  /** The suppliers and the purchase orders (E1-44). */
  readonly purchasing: PurchasingServices;
  /** The fast receiving panel (E1-77); absent in tests that do not use it. */
  readonly receiving?: FastReceivingService;
  /** The keys, the ticket, the printer and the list of sales. */
  readonly tools: ToolsServices;
  /** The log of what customers ask for and the store does not carry (E1-49). */
  readonly missingItems: MissingItemsServices;
  /** The quotes of the store (F2-07). */
  readonly quotes: QuoteServices;
  /** The repair orders of the workshop (F2-17, F2-19); absent in tests that do not use them. */
  readonly repairs?: RepairServices;
  /** The lots, the serials and the age-restricted products (F4-16, F4-17, F4-20). */
  readonly traceability?: TraceabilityBook;
  /** Goods sent to and received from the other branches (F4-06, ADR 0151). */
  readonly transfers?: TransferBook;
  readonly dining?: DiningBook;
  /** The customers (F2-04); absent in tests that do not use them. */
  readonly customers?: CustomerBook;
  /** The customer accounts and the layaways (F2-08, F2-09, F2-10); absent in tests that do not use them. */
  readonly accounts?: AccountServices;
  /** The tradesmen club (F2-06); absent in tests that do not use it. */
  readonly club?: ClubBook;
  readonly supplierCatalog: SupplierCatalogServices;
  /** Saves the whole catalog as a PDF, an Excel workbook or a CSV (E1-55). */
  readonly catalogExporter: Pick<CatalogExporter, 'export'>;
  /** The operating expenses of the business (E1-56). */
  readonly expenses: ExpenseBook;
  /** Saves the illustrated report of the business as a PDF (E1-57). */
  readonly reportExporter: Pick<ReportExporter, 'export'>;
  /** The ticket of each cash cut (E1-69); absent in tests that do not use it. */
  readonly cutTicket?: CutTicketServices;
  /** «Conectar a la nube» (E1-82); absent in tests that do not use it. */
  readonly cloud?: CloudLink;
}

/** Nobody is signed in, or the person signed in may not do this. The screen should have shown the sign-in first. */
export class NotAllowedError extends Error {
  /** @param message what was refused */
  constructor(message: string) {
    super(message);
    this.name = 'NotAllowedError';
  }
}

/** Whatever crosses the bridge is checked again here, because the database must not depend on the screen being right. */
function requireLookupText(value: unknown): string {
  if (typeof value !== 'string' || value.length > MAX_LOOKUP_TEXT_LENGTH) {
    throw new TypeError(`Expected a text of at most ${MAX_LOOKUP_TEXT_LENGTH} characters`);
  }
  return value;
}

/**
 * Registers what the main process answers to the screen. Every channel refuses calls from any other page, and everything
 * that touches sales or the catalog also refuses calls while nobody is signed in, so a screen that skipped the sign-in
 * could not sell.
 *
 * @param rendererEntry address the register screen was loaded from
 * @param services the local data the answers come from
 */
export function registerIpcHandlers(
  rendererEntry: string,
  { auth, cash, returns, admin, inventory, reports, dashboard, dashboardExporter, daySales, catalog, prices, products, packagings, missingCosts, appearance, pendingSales, coupons, salePayments, purchasing, receiving, tools, missingItems, quotes, repairs, traceability, transfers, dining, supplierCatalog, catalogExporter, expenses, reportExporter, customers, accounts, cutTicket, club, cloud }: IpcServices,
): void {
  const answerScreen = <Result>(channel: string, respond: (argument: unknown) => Result): void => {
    ipcMain.handle(channel, (event, argument: unknown) => {
      assertTrustedSender(event.senderFrame?.url, rendererEntry);
      return respond(argument);
    });
  };
  const answerSignedIn = <Result>(channel: string, respond: (argument: unknown, user: UserSummary) => Result): void => {
    answerScreen(channel, (argument) => {
      const user = auth.currentUser();
      if (user === null) {
        throw new NotAllowedError('Sign in first');
      }
      return respond(argument, user);
    });
  };
  const answerOwner = <Result>(channel: string, respond: (argument: unknown) => Result): void => {
    answerSignedIn(channel, (argument, user) => {
      if (user.role !== 'owner') {
        throw new NotAllowedError('Only the owner can do this');
      }
      return respond(argument);
    });
  };

  answerScreen(IPC_CHANNELS.getAppInfo, (): AppInfo => ({ version: app.getVersion() }));
  answerScreen(IPC_CHANNELS.getAppearance, () => appearance.read());
  answerScreen(
    IPC_CHANNELS.getAuthState,
    (): AuthState => ({
      needsSetup: auth.needsSetup(),
      users: auth.listUsers(),
      current: auth.currentUser(),
      captureDay: auth.captureDay(),
      captureDays: auth.captureDayOptions(),
      pastDays: auth.pastCaptureDays(),
    }),
  );
  answerScreen(IPC_CHANNELS.setupOwner, (request): UserSummary => {
    const { name, pin } = parseSetupRequest(request);
    return auth.setupOwner(name, pin);
  });
  answerScreen(IPC_CHANNELS.login, (request): LoginResult => {
    const { userId, pin, capture } = parseLoginRequest(request);
    return auth.login(userId, pin, capture);
  });
  answerScreen(IPC_CHANNELS.logout, (): void => auth.logout());
  answerOwner(IPC_CHANNELS.createUser, (request): UserSummary => {
    const { name, role, pin } = parseCreateUserRequest(request);
    return auth.createUser(name, role, pin);
  });
  answerOwner(IPC_CHANNELS.saveAppearance, (value): void => {
    if (!isAppearance(value)) {
      throw new TypeError('Expected a complete appearance with allowed values');
    }
    appearance.save(value);
  });

  answerSignedIn(IPC_CHANNELS.findReturnableSale, (folio): FindReturnableResult => returns.findSale(parseFolioText(folio)));
  answerSignedIn(IPC_CHANNELS.createReturn, (request): ReturnResult => returns.create(parseReturnRequest(request)));
  answerSignedIn(IPC_CHANNELS.getCashStatus, (): CashStatus => cash.status());
  answerSignedIn(IPC_CHANNELS.openCashSession, (request): OpenCashResult => cash.open(parseOpenRequest(request)));
  answerSignedIn(IPC_CHANNELS.recordCashMovement, (request): CashMovementResult => cash.recordMovement(parseMovementRequest(request)));
  answerSignedIn(IPC_CHANNELS.closeCashSession, (request): CloseCashResult => cash.close(parseCloseRequest(request)));
  answerOwner(IPC_CHANNELS.setWithdrawalLimit, (request): CashStatus => cash.setWithdrawalLimit(parseLimitRequest(request)));

  answerOwner(IPC_CHANNELS.getKardex, (productId): Kardex | null => inventory.kardex(parseProductId(productId)));
  answerSignedIn(IPC_CHANNELS.adjustStock, (request): AdjustStockResult => inventory.adjust(parseAdjustStockRequest(request)));
  answerOwner(IPC_CHANNELS.checkLedger, (): LedgerCheck => inventory.verifyLedger());
  answerOwner(IPC_CHANNELS.getDailyReport, (date): DailyReport => reports.daily(requireDayText(date)));

  // A cashier may ask too: the service gives them only their shift, or the whole summary with the PIN of an owner.
  answerSignedIn(DASHBOARD_CHANNELS.getDashboard, (request, user): DashboardResult => dashboard.summary(parseDashboardRequest(request), user));
  answerSignedIn(DASHBOARD_CHANNELS.exportDashboard, (request, user): Promise<ExportResult> => {
    const format = parseExportFormat((request as { format?: unknown } | null)?.format);
    return dashboardExporter.export(parseDashboardRequest((request as { request?: unknown } | null)?.request), format, user);
  });
  // A cashier may ask with the PIN of an owner; the service writes down every refusal.
  answerSignedIn(DASHBOARD_CHANNELS.getIncomeStatement, (request, user): StatementResult => dashboard.statement(parseStatementRequest(request), user));
  answerSignedIn(DASHBOARD_CHANNELS.exportIncomeStatement, (request, user): Promise<ExportResult> => {
    const format = parseExportFormat((request as { format?: unknown } | null)?.format);
    return dashboardExporter.exportStatement(parseStatementRequest((request as { request?: unknown } | null)?.request), format, user);
  });
  // A cashier may ask with the PIN of an owner; the exporter writes down every refusal and every file.
  answerSignedIn(DASHBOARD_CHANNELS.exportBusinessReport, (request, user): Promise<ExportResult> => reportExporter.export(parseBusinessReportRequest(request), user));
  registerExpenseHandlers(answerSignedIn, expenses);
  registerDaySalesHandlers(answerSignedIn, daySales.service, daySales.exporter);

  answerOwner(IPC_CHANNELS.importCatalog, (): Promise<ImportOutcome> => admin.importCatalog());
  answerOwner(IPC_CHANNELS.getBackupStatus, (): BackupStatus => admin.backupStatus());
  answerOwner(IPC_CHANNELS.configureBackup, (request): Promise<BackupOutcome> => admin.configureBackup(parsePassphraseRequest(request)));
  answerOwner(IPC_CHANNELS.backupNow, (): BackupOutcome => admin.backupNow());
  answerOwner(IPC_CHANNELS.restoreBackup, (request): Promise<RestoreOutcome> => admin.restoreBackup(parsePassphraseRequest(request)));

  answerSignedIn(IPC_CHANNELS.findProductByCode, (code): CatalogProduct | null => catalog.findByCode(requireLookupText(code), { forSale: true }));
  answerSignedIn(IPC_CHANNELS.searchProducts, (text): CatalogProduct[] => catalog.search(requireLookupText(text), SEARCH_RESULT_LIMIT, { forSale: true }));
  answerSignedIn(IPC_CHANNELS.getPriceInfo, (productId): PriceInfo | null => prices.info(parseProductId(productId)));
  answerSignedIn(IPC_CHANNELS.changePrice, (request): ChangePriceResult => prices.change(parseChangePriceRequest(request)));
  answerSignedIn(IPC_CHANNELS.createProduct, (request): CreateProductResult => products.create(parseNewProductRequest(request)));
  answerSignedIn(IPC_CHANNELS.findProducts, (text): ProductSummary[] => products.find(requireLookupText(text)));
  answerSignedIn(IPC_CHANNELS.getProductDetail, (productId): ProductPanelDetail | null => products.panelDetail(parseProductId(productId)));
  answerSignedIn(IPC_CHANNELS.updateProduct, (request): UpdateProductResult => products.update(parseUpdateProductRequest(request)));
  answerSignedIn(IPC_CHANNELS.listGivenUpProducts, (ownerPin): GivenUpListResult => products.listGivenUp(parseOwnerPin(ownerPin)));
  answerSignedIn(IPC_CHANNELS.previewReactivation, (productId): ReactivationPreview | null => products.previewReactivation(parseProductId(productId)));
  answerSignedIn(IPC_CHANNELS.reactivateProduct, (request): ReactivateProductResult => products.reactivate(parseReactivateProductRequest(request)));
  if (missingCosts !== undefined) {
    // Reading is open to anyone signed in, as the panel of a product is; the cost is saved by updateProduct, with its PIN.
    answerSignedIn(IPC_CHANNELS.listMissingCosts, (): MissingCostProduct[] => missingCosts.list());
  }
  if (packagings !== undefined) {
    answerSignedIn(IPC_CHANNELS.listPackagings, (productId): ProductPackaging[] => packagings.list(parseProductId(productId)));
    answerSignedIn(IPC_CHANNELS.savePackaging, (request): SavePackagingResult => packagings.save(parseSavePackagingRequest(request)));
    answerSignedIn(IPC_CHANNELS.removePackaging, (request): RemovePackagingResult => packagings.remove(parseRemovePackagingRequest(request)));
  }
  answerSignedIn(IPC_CHANNELS.savePendingSale, (request): SavePendingSaleResult => pendingSales.save(parsePendingSaleRequest(request)));
  answerSignedIn(IPC_CHANNELS.listPendingSales, (): PendingSale[] => pendingSales.list());
  answerSignedIn(IPC_CHANNELS.listPromotionRules, (): readonly PromotionRuleRecord[] => pendingSales.promotionRules());
  if (coupons !== undefined) {
    answerSignedIn(IPC_CHANNELS.claimCoupon, (request): Promise<ClaimCouponResult> => coupons.claim(parseClaimCouponRequest(request)));
    answerSignedIn(IPC_CHANNELS.releaseCoupon, (redemptionId): Promise<void> => coupons.release(parseCouponRedemptionId(redemptionId)));
  }
  answerSignedIn(IPC_CHANNELS.checkoutSale, (request): Promise<CheckoutSaleResult> => salePayments.checkout(parsePaymentRequest(request)));
  answerSignedIn(IPC_CHANNELS.reprintLastTicket, (): Promise<ReprintResult> => salePayments.reprintLast());
  answerSignedIn(IPC_CHANNELS.peekCardFolio, (): string => tools.cardFolios.peek());
  answerSignedIn(IPC_CHANNELS.printSaleTicket, (saleId): Promise<PrintTicketResult> => salePayments.printTicket(parseSaleId(saleId)));
  answerSignedIn(IPC_CHANNELS.confirmPendingSale, (request): CheckoutSaleResult => salePayments.confirm(parsePaymentRequest(request)));
  answerSignedIn(IPC_CHANNELS.cancelPendingSale, (saleId): void => pendingSales.cancel(parseSaleId(saleId)));
  registerPurchasingHandlers(answerSignedIn, purchasing);
  if (receiving !== undefined) {
    registerFastReceivingHandlers(answerSignedIn, receiving);
  }
  registerToolsHandlers(answerSignedIn, (message) => new NotAllowedError(message), tools);
  registerMissingItemsHandlers(answerSignedIn, (message) => new NotAllowedError(message), missingItems);
  registerQuoteHandlers(answerSignedIn, quotes);
  if (repairs !== undefined) {
    registerRepairHandlers(answerSignedIn, repairs);
  }
  if (traceability !== undefined) {
    registerTraceabilityHandlers(answerSignedIn, traceability);
  }
  if (transfers !== undefined) {
    registerTransferHandlers(answerSignedIn, transfers);
  }
  if (dining !== undefined) {
    registerDiningHandlers(answerSignedIn, dining);
  }
  if (customers !== undefined) {
    registerCustomerHandlers(answerSignedIn, customers);
  }
  if (club !== undefined) {
    registerClubHandlers(answerSignedIn, club);
  }
  if (accounts !== undefined) {
    registerAccountHandlers(answerSignedIn, accounts);
  }
  registerSupplierCatalogHandlers(answerSignedIn, (message) => new NotAllowedError(message), supplierCatalog);
  registerCatalogExportHandlers(answerSignedIn, catalogExporter);
  if (cutTicket !== undefined) {
    registerCutTicketHandlers(answerSignedIn, (message) => new NotAllowedError(message), cutTicket);
  }
  if (cloud !== undefined) {
    registerCloudHandlers(answerSignedIn, (message) => new NotAllowedError(message), cloud);
  }
}
