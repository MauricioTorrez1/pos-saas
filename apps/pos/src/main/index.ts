import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { app, BrowserWindow, dialog, safeStorage } from 'electron';

import { AdminActions, type PassphraseVault } from './admin/admin-actions';
import { applyPendingRestore } from './backup/backup-service';
import { claimSingleInstance, describeStartupError } from './startup-guard';
import { CatalogImporter } from './import/catalog-importer';
import { AuditLog } from './audit/audit-log';
import { OwnerGate } from './auth/owner-gate';
import { InventoryService } from './inventory/inventory-service';
import { StockStore } from './inventory/stock-store';

import { AuthService } from './auth/auth-service';
import { CashService } from './cash/cash-service';
import { CaptureDays } from './cash/capture-days';
import { SaleDayMoves } from './tools/sale-day-move';
import { CashSessionStore } from './cash/cash-session-store';
import { CutReportReader } from './cash/cut-report-reader';
import { CutRevisions } from './cash/cut-revisions';
import { CutTicketPrintLog } from './cash/cut-ticket-ipc';
import { UserStore } from './auth/user-store';
import { PendingSales } from './checkout/pending-sales';
import { DashboardExporter } from './reports/dashboard-exporter';
import { DashboardService } from './reports/dashboard-service';
import { DaySalesExporter } from './reports/day-sales-ipc';
import { DaySalesService } from './reports/day-sales-service';
import { MissingItemsLog } from './missing/missing-items-log';
import { QuoteBook } from './quotes/quote-book';
import { RepairBook } from './repairs/repair-book';
import { REPAIR_PHOTOS_FOLDER, RepairPhotoBook } from './repairs/repair-photo-book';
import { combineLoops, HttpPhotoUploadTransport, startRepairPhotoUploads } from './repairs/repair-photo-uploader';
import { TraceabilityBook } from './traceability/traceability-book';
import { TransferBook } from './branches/transfer-book';
import { DiningBook } from './dining/dining-book';
import { AccountBook } from './customers/account-book';
import { ClubBook } from './club/club-book';
import { CustomerBook } from './customers/customer-book';
import { LayawayBook } from './layaways/layaway-book';
import { ExpenseBook } from './expenses/expense-book';
import { printHtmlToPdf } from './reports/pdf-printer';
import { ReportService } from './reports/report-service';
import { ReturnService } from './returns/return-service';
import { ReturnStore } from './returns/return-store';
import { SaleCheckout } from './checkout/sale-checkout';
import { TicketPrintLog } from './checkout/ticket-print-log';
import { SalePayments } from './checkout/sale-payments';
import { renderTicket } from './checkout/ticket/ticket';
import { normalizePrinterShare } from '../shared/register-tools';
import { SalesHistory } from './tools/sales-history';
import { SwitchablePrinter } from './tools/switchable-printer';
import { ToolsStore } from './tools/tools-store';
import { toTicketData } from './checkout/ticket/ticket-data';
import { createFakeHardware } from './hardware/fakes/fake-hardware';
import { RecordingPrinter } from './hardware/fakes/recording-printer';
import { PrinterCashDrawer } from './hardware/printer-cash-drawer';
import { registerIpcHandlers } from './ipc-handlers';
import { MissingCostReader } from './products/missing-cost-reader';
import { PackagingService } from './products/packaging-service';
import { AppearanceStore } from './local-store/appearance-store';
import { CardFolioBook } from './local-store/card-folio-book';
import { LocalStore } from './local-store/local-store';
import { LOCAL_TENANT_ID } from './local-store/local-tenant';
import { ProductCatalog } from './local-store/product-catalog';
import { PriceChangeService } from './pricing/price-change-service';
import { ProductReader } from './products/product-reader';
import { electronExportPorts } from './purchasing/electron-export-ports';
import { CatalogExporter } from './catalog-export/catalog-exporter';
import { CatalogReader } from './catalog-export/catalog-reader';
import { printLandscapePdf } from './catalog-export/landscape-pdf';
import { ReportExporter } from './business-report/report-exporter';
import { ReportReader } from './business-report/report-reader';
import { printPagedPdf } from './reports/paged-pdf';
import { OrderExporter } from './purchasing/order-exporter';
import { CycleCountService } from './inventory/cycle-count-service';
import { PayableBook } from './purchasing/payable-book';
import { FastReceivingService } from './purchasing/fast-receiving-service';
import { PurchaseReceiptService } from './purchasing/purchase-receipt-service';
import { PurchaseOrderService } from './purchasing/purchase-order-service';
import { OrderReviewService } from './purchasing/order-review-service';
import { equivalenceAssistantFromEnvironment } from './purchasing/analytics-equivalence-assistant';
import { CatalogEquivalenceService } from './purchasing/catalog-equivalence-service';
import { CatalogLinkReviewService } from './purchasing/catalog-link-review-service';
import { SupplierCatalogService } from './purchasing/supplier-catalog-service';
import { SupplierService } from './purchasing/supplier-service';
import { ProductService } from './products/product-service';
import { seedSampleCatalogIfEmpty } from './local-store/sample-catalog';
import { SaleStore } from './local-store/sale-store';
import { openMainWindow } from './main-window';
import { ExitGuard } from './exit/exit-guard';
import { guardWindowClose } from './exit/exit-ipc';
import { EXIT_CHANNELS } from '../shared/exit-api';
import { CloudCredentialStore } from './sync/cloud-credential-store';
import { CloudLink } from './sync/cloud-link';
import { HttpCouponClient } from './promotions/coupon-client';
import { CouponDesk } from './promotions/coupon-desk';
import { startSyncIfConfigured } from './sync/start-sync';
import { readStoredPromotionRules } from './promotions/promotion-rule-store';

const PRELOAD_PATH = join(import.meta.dirname, '../preload/index.cjs');
const RENDERER_HTML_PATH = join(import.meta.dirname, '../renderer/index.html');
const DATABASE_FILE_NAME = 'pos.db';
const UNNAMED_BUSINESS = 'Tlapalería';

/** Uses the dev server while developing. A packaged app ignores the variable, so nothing can point it at another page. */
function resolveRendererEntry(): string {
  const devServerUrl = process.env.ELECTRON_RENDERER_URL;
  return !app.isPackaged && devServerUrl ? devServerUrl : pathToFileURL(RENDERER_HTML_PATH).href;
}

/**
 * Runs before any window opens, so the screen never works on a schema that is out of date. Without a
 * window the cashier would see nothing, so a failure here is the one startup error that gets a message.
 *
 * @returns the open store, which closes by itself when the app quits
 */
function openLocalStore(): LocalStore {
  try {
    // A restore that was waiting for the restart is applied before the database opens, and the old one is kept beside it.
    applyPendingRestore(app.getPath('userData'), DATABASE_FILE_NAME);
    const store = LocalStore.open({
      path: join(app.getPath('userData'), DATABASE_FILE_NAME),
      appVersion: app.getVersion(),
    });
    app.once('will-quit', () => store.close());
    seedSampleCatalogIfEmpty(store, LOCAL_TENANT_ID);
    return store;
  } catch (error) {
    const detail = describeStartupError(error);
    dialog.showErrorBox(
      'La caja no pudo abrir su base de datos',
      `No se abrió para no dañar los datos. Avísale a soporte y compárteles este mensaje:\n\n${detail}`,
    );
    throw error;
  }
}

/**
 * Picks the ticket printer. The owner sets it in the settings of the register, as a printer shared by Windows such as
 * `\localhost\TM-T20`. `POS_PRINTER_SHARE` still works for a register set up before the settings existed. Without
 * either, the register sells normally and prints nothing, because a missing printer must never stop a sale.
 */
function choosePrinter(tools: ToolsStore): SwitchablePrinter {
  return new SwitchablePrinter(() => tools.printerShare() || normalizePrinterShare(process.env.POS_PRINTER_SHARE ?? '') || '', new RecordingPrinter());
}

const BACKUP_KEY_FILE_NAME = 'backup.key';
const BACKUP_INTERVAL_MS = 60 * 60 * 1000;

/** The passphrase of the backups, kept encrypted by Windows for this user, so it is never in the database or in plain text. */
function backupVault(): PassphraseVault {
  const file = join(app.getPath('userData'), BACKUP_KEY_FILE_NAME);
  return {
    read: () => {
      if (!existsSync(file) || !safeStorage.isEncryptionAvailable()) {
        return null;
      }
      return safeStorage.decryptString(readFileSync(file));
    },
    save: (passphrase) => {
      if (!safeStorage.isEncryptionAvailable()) {
        throw new Error('Windows cannot protect the passphrase on this computer');
      }
      writeFileSync(file, safeStorage.encryptString(passphrase));
    },
  };
}

async function pickPath(properties: ('openFile' | 'openDirectory')[], title: string): Promise<string | null> {
  const { canceled, filePaths } = await dialog.showOpenDialog({ title, properties });
  return canceled ? null : (filePaths[0] ?? null);
}

async function pickSavePath(title: string, defaultName: string, filterName: string, extension: string): Promise<string | null> {
  const { canceled, filePath } = await dialog.showSaveDialog({
    title,
    defaultPath: join(app.getPath('documents'), defaultName),
    filters: [{ name: filterName, extensions: [extension] }],
  });
  return canceled || filePath === undefined ? null : filePath;
}

async function start(): Promise<void> {
  await app.whenReady();
  const store = openLocalStore();
  const rendererEntry = resolveRendererEntry();
  const catalog = new ProductCatalog(store, LOCAL_TENANT_ID);
  const sales = new SaleStore(store, LOCAL_TENANT_ID);
  const appearance = new AppearanceStore(store, LOCAL_TENANT_ID);
  // A session may capture the sales of a recent past day with the approval of an owner (E1-60, ADR 0076).
  const auth = new AuthService(new UserStore(store, LOCAL_TENANT_ID), undefined, {
    captureDays: new CaptureDays(store, LOCAL_TENANT_ID),
    audit: new AuditLog(store, LOCAL_TENANT_ID),
  });
  const customers = new CustomerBook(store, LOCAL_TENANT_ID, auth, new AuditLog(store, LOCAL_TENANT_ID));
  // Lots with their expiry, serial numbers and products for adults; every other product works as before (ADR 0148).
  const traceability = new TraceabilityBook(store, LOCAL_TENANT_ID, {
    auth,
    audit: new AuditLog(store, LOCAL_TENANT_ID),
    gate: new OwnerGate(auth, new AuditLog(store, LOCAL_TENANT_ID)),
  });
  // Goods sent to and received from the other branches of the business, without internet (F4-06, ADR 0151).
  const transfers = new TransferBook(store, LOCAL_TENANT_ID, {
    auth,
    audit: new AuditLog(store, LOCAL_TENANT_ID),
    gate: new OwnerGate(auth, new AuditLog(store, LOCAL_TENANT_ID)),
    traceability,
  });
  // The tables of a restaurant and their kitchen tickets, kept here so an open check survives a restart (F4-19, ADR 0158).
  // A station without a printer of its own prints on the ticket printer.
  const dining = new DiningBook(store, LOCAL_TENANT_ID, {
    catalog,
    currentUser: () => auth.currentUser(),
    printerFor: (sharePath) => (sharePath === null ? printer : new SwitchablePrinter(() => sharePath, new RecordingPrinter())),
  });
  // The owner connects the register from Administración (E1-82, ADR 0117); POS_SYNC_URL still wins for development and
  // tests. Without either the register sells as usual and keeps its operations until it is connected.
  let couponClient: HttpCouponClient | null = null;
  // Built below, once the repair book exists; the upload loop reads it when it runs.
  let repairPhotos: RepairPhotoBook | null = null;
  const coupons = new CouponDesk(store, LOCAL_TENANT_ID, () => couponClient);
  const cloud = new CloudLink({
    store,
    tenantId: LOCAL_TENANT_ID,
    credentials: new CloudCredentialStore(app.getPath('userData'), safeStorage),
    environment: { syncUrl: process.env.POS_SYNC_URL, deviceToken: process.env.POS_DEVICE_TOKEN },
    startSync: (coreUrl, deviceToken, observer) => {
      // The coupons ask the same core with the same credential the sync uses (F3-15, ADR 0153).
      couponClient = new HttpCouponClient({ baseUrl: coreUrl.trim(), ...(deviceToken === undefined ? {} : { deviceToken }) });
      const loops = startSyncIfConfigured(store, LOCAL_TENANT_ID, coreUrl, deviceToken, customers, observer, { transfers, traceability, businessSetup: (setup) => dining.replaceSetup(setup) });
      // The photos of the repairs go up in a loop of their own, with the same credential (F2-18, ADR 0164).
      const photoUploads = startRepairPhotoUploads(() => repairPhotos, new HttpPhotoUploadTransport({ baseUrl: coreUrl.trim(), ...(deviceToken === undefined ? {} : { deviceToken }) }));
      return combineLoops(loops, photoUploads);
    },
    audit: new AuditLog(store, LOCAL_TENANT_ID),
  });
  cloud.start();
  app.once('will-quit', () => cloud.stop());
  // Each card payment gets a local folio with the prefix of the business and the code of this register (E1-83, ADR 0126).
  const cardFolios = new CardFolioBook(store, LOCAL_TENANT_ID, {
    businessName: () => appearance.read().businessName,
    registerCode: () => cloud.registerCode(),
  });
  sales.useCardFolios(cardFolios);
  const cashStore = new CashSessionStore(store, LOCAL_TENANT_ID);
  const repairBook = new RepairBook(store, LOCAL_TENANT_ID, {
    folioPrefix: () => cardFolios.prefix(),
    registerCode: () => cloud.registerCode(),
    cash: cashStore,
    audit: new AuditLog(store, LOCAL_TENANT_ID),
    gate: new OwnerGate(auth, new AuditLog(store, LOCAL_TENANT_ID)),
    // A spare part takes its stock out of the ledger; the balance of a delivery enters the drawer (F2-22, F2-23, ADR 0135).
    catalog,
    stock: new StockStore(store, LOCAL_TENANT_ID),
    // A balance paid by card takes the next local folio of the sales (F2-23b, ADR 0138).
    cardFolios,
  });
  // The photos of a received device live in their own folder, never in the database (F2-18, ADR 0164).
  repairPhotos = new RepairPhotoBook(store, LOCAL_TENANT_ID, { directory: join(app.getPath('userData'), REPAIR_PHOTOS_FOLDER), orders: repairBook });
  const cash = new CashService(cashStore, auth, new AuditLog(store, LOCAL_TENANT_ID));
  // Credit is checked against the copy of the accounts this register has; with a core, a copy older than five minutes
  // needs the owner (F2-09, ADR 0097). The payments on account and the layaway deposits land in today's drawer.
  // The club writes its points inside the transactions of the sale, the return and the payment on account, so a points
  // movement never exists without what caused it (F2-06, ADR 0101).
  const club = new ClubBook(store, LOCAL_TENANT_ID, {
    audit: new AuditLog(store, LOCAL_TENANT_ID),
    gate: new OwnerGate(auth, new AuditLog(store, LOCAL_TENANT_ID)),
  });
  sales.onCompleted((saleId, payments, completedAt) => club.onSaleCompleted(saleId, payments, completedAt));
  const returnStore = new ReturnStore(store, LOCAL_TENANT_ID);
  returnStore.onRegistered((returnId, saleId, occurredAt) => club.onReturnRegistered(returnId, saleId, occurredAt));
  const accounts = new AccountBook(store, LOCAL_TENANT_ID, {
    audit: new AuditLog(store, LOCAL_TENANT_ID),
    gate: new OwnerGate(auth, new AuditLog(store, LOCAL_TENANT_ID)),
    openSessionId: () => cash.openSessionId(),
    coreConfigured: () => cloud.isConnected(),
    onPayment: (customerId, paymentId, amountCents, occurredAt) => club.onAccountPayment(customerId, paymentId, amountCents, occurredAt),
  });
  const layaways = new LayawayBook(store, LOCAL_TENANT_ID, {
    catalog,
    sales,
    audit: new AuditLog(store, LOCAL_TENANT_ID),
    gate: new OwnerGate(auth, new AuditLog(store, LOCAL_TENANT_ID)),
    openSessionId: () => cash.openSessionId(),
  });
  const admin = new AdminActions({
    store,
    importer: new CatalogImporter(store, LOCAL_TENANT_ID, new StockStore(store, LOCAL_TENANT_ID)),
    settings: cashStore,
    vault: backupVault(),
    userDataDirectory: app.getPath('userData'),
    pickFile: (title) => pickPath(['openFile'], title),
    pickFolder: (title) => pickPath(['openDirectory'], title),
  });
  // One copy an hour, and one soon after starting. A failure is kept in the status instead of stopping the register.
  const backupTimer = setInterval(() => admin.backupNow(), BACKUP_INTERVAL_MS);
  backupTimer.unref();
  app.once('will-quit', () => clearInterval(backupTimer));
  const tools = new ToolsStore(store, LOCAL_TENANT_ID);
  const printer = choosePrinter(tools);
  // The drawer hangs from the printer, so both are real once the printer is configured and fakes until then (ADR 0028).
  const checkout = new SaleCheckout({
    hardware: { ...createFakeHardware(), printer, cashDrawer: new PrinterCashDrawer(printer) },
    sales,
    renderTicket: (sale, receipt) =>
      renderTicket(
        toTicketData(appearance.read().businessName || UNNAMED_BUSINESS, sale, { ...receipt, isReprint: false, club: club.ticketInfo(sale.saleId) }),
        tools.ticketDesign(),
      ),
  });
  const prices = new PriceChangeService(store, LOCAL_TENANT_ID, auth, catalog, new AuditLog(store, LOCAL_TENANT_ID));
  const inventory = new InventoryService(store, LOCAL_TENANT_ID, auth, new StockStore(store, LOCAL_TENANT_ID), new AuditLog(store, LOCAL_TENANT_ID), catalog, (productId) => layaways.reservedMilli(productId));
  const suppliers = new SupplierService(store, LOCAL_TENANT_ID, auth, new AuditLog(store, LOCAL_TENANT_ID));
  const supplierCatalog = new SupplierCatalogService(store, LOCAL_TENANT_ID, new AuditLog(store, LOCAL_TENANT_ID), suppliers);
  // A product whose code is in a supplier's list can be linked to that item as it is created (E1-66) or edited (E1-79).
  const products = new ProductService(store, LOCAL_TENANT_ID, auth, new AuditLog(store, LOCAL_TENANT_ID), new ProductReader(store, LOCAL_TENANT_ID), catalog, inventory, supplierCatalog);
  const dashboard = new DashboardService(store, LOCAL_TENANT_ID, new OwnerGate(auth, new AuditLog(store, LOCAL_TENANT_ID)));
  const productReader = new ProductReader(store, LOCAL_TENANT_ID);
  const packagings = new PackagingService(store, LOCAL_TENANT_ID, auth, new AuditLog(store, LOCAL_TENANT_ID), catalog, productReader);
  const orders = new PurchaseOrderService(store, LOCAL_TENANT_ID, auth, new AuditLog(store, LOCAL_TENANT_ID), suppliers, productReader, catalog);
  const payables = new PayableBook(store, LOCAL_TENANT_ID, auth, new AuditLog(store, LOCAL_TENANT_ID), cashStore);
  const counts = new CycleCountService(store, LOCAL_TENANT_ID, auth, new AuditLog(store, LOCAL_TENANT_ID), new StockStore(store, LOCAL_TENANT_ID), catalog, productReader);
  const receipts = new PurchaseReceiptService(store, LOCAL_TENANT_ID, auth, new AuditLog(store, LOCAL_TENANT_ID), orders, new StockStore(store, LOCAL_TENANT_ID), payables);
  const exporter = new OrderExporter(
    auth,
    new AuditLog(store, LOCAL_TENANT_ID),
    (orderId) => orders.get(orderId),
    electronExportPorts(() => appearance.read().businessName || UNNAMED_BUSINESS),
  );
  registerIpcHandlers(rendererEntry, {
    receiving: new FastReceivingService(store, LOCAL_TENANT_ID, auth, suppliers, orders, receipts, productReader, catalog),
    purchasing: { suppliers, orders, receipts, payables, counts, exporter, reviews: new OrderReviewService(store, LOCAL_TENANT_ID, auth, new AuditLog(store, LOCAL_TENANT_ID), orders, suppliers, productReader) },
    auth,
    cloud,
    dashboard,
    dashboardExporter: new DashboardExporter(dashboard, {
      pickSavePath,
      renderPdf: printHtmlToPdf,
      businessName: () => appearance.read().businessName || UNNAMED_BUSINESS,
    }),
    daySales: (() => {
      const service = new DaySalesService(store, LOCAL_TENANT_ID, new OwnerGate(auth, new AuditLog(store, LOCAL_TENANT_ID)));
      const exporter = new DaySalesExporter(service, { pickSavePath, renderPdf: printHtmlToPdf, businessName: () => appearance.read().businessName || UNNAMED_BUSINESS });
      return { service, exporter };
    })(),
    cash,
    prices,
    products,
    packagings,
    missingCosts: new MissingCostReader(store, LOCAL_TENANT_ID),
    // A return happens today, so its refund always leaves today's drawer, even during a backdated capture (E1-60).
    returns: new ReturnService(returnStore, auth, {
      openSessionId: () => cashStore.findOpen(auth.captureDay() === null ? auth.workDay() : null)?.id ?? null,
    }),
    admin,
    inventory,
    reports: new ReportService(store, LOCAL_TENANT_ID, auth),
    catalog,
    appearance,
    pendingSales: new PendingSales(catalog, sales, () => {
      const cashierId = auth.currentUser()?.id;
      const cashSessionId = cash.openSessionId();
      return cashierId === undefined || cashSessionId === null ? null : { cashierId, cashSessionId };
    }, { auth, audit: new AuditLog(store, LOCAL_TENANT_ID) }, prices, club, {
      rules: () => readStoredPromotionRules(store, LOCAL_TENANT_ID),
      // The sale goes on at its prices; the log and the audit say why no promotion applied (F3-14, ADR 0144).
      failed: (error) => {
        console.warn('Promotions could not be applied; the sale goes at its prices', error);
        const userId = auth.currentUser()?.id;
        if (userId !== undefined) {
          new AuditLog(store, LOCAL_TENANT_ID).record({ userId, action: 'promotion.evaluation_failed', entity: 'promotion', entityId: 'checkout', detail: String(error) });
        }
      },
      // The serials and the lots a cashier chose are checked before the sale is saved (F4-16, F4-17, ADR 0148).
    }, new TraceabilityBook(store, LOCAL_TENANT_ID), coupons, dining),
    coupons,
    salePayments: new SalePayments(sales, checkout, {
      printer,
      businessName: () => appearance.read().businessName || UNNAMED_BUSINESS,
      ticketDesign: () => tools.ticketDesign(),
      printLog: new TicketPrintLog(store, LOCAL_TENANT_ID, {
        audit: new AuditLog(store, LOCAL_TENANT_ID),
        currentUserId: () => auth.currentUser()?.id ?? null,
      }),
      clubTicket: (saleId) => club.ticketInfo(saleId),
    }, {
      customerOf: (saleId) => sales.customerOf(saleId),
      check: (check) => {
        const user = auth.currentUser();
        if (user === null) {
          throw new Error('Nobody is signed in to sell on credit');
        }
        return accounts.checkCredit(check, user);
      },
    }, club),
    tools: {
      store: tools,
      history: new SalesHistory(store, LOCAL_TENANT_ID, catalog),
      moves: new SaleDayMoves(
        store,
        LOCAL_TENANT_ID,
        new OwnerGate(auth, new AuditLog(store, LOCAL_TENANT_ID)),
        new AuditLog(store, LOCAL_TENANT_ID),
        new CaptureDays(store, LOCAL_TENANT_ID),
      ),
      printer,
      audit: new AuditLog(store, LOCAL_TENANT_ID),
      businessName: () => appearance.read().businessName || UNNAMED_BUSINESS,
      cardFolios,
    },
    supplierCatalog: {
      catalog: supplierCatalog,
      pickFile: (title) => pickPath(['openFile'], title),
      // Without POS_ANALYTICS_URL and POS_ANALYTICS_TOKEN the matcher works with its rules only, without internet.
      equivalences: new CatalogEquivalenceService(
        store,
        LOCAL_TENANT_ID,
        new AuditLog(store, LOCAL_TENANT_ID),
        equivalenceAssistantFromEnvironment(process.env.POS_ANALYTICS_URL, process.env.POS_ANALYTICS_TOKEN),
      ),
      // The products that already existed when the lists were imported, linked once the owner approves each cost (E1-79).
      linkReview: new CatalogLinkReviewService(store, LOCAL_TENANT_ID, supplierCatalog, products),
      orders,
      pickSavePath,
      renderPdf: printHtmlToPdf,
      businessName: () => appearance.read().businessName || UNNAMED_BUSINESS,
    },
    expenses: new ExpenseBook(store, LOCAL_TENANT_ID, cashStore, new OwnerGate(auth, new AuditLog(store, LOCAL_TENANT_ID)), new AuditLog(store, LOCAL_TENANT_ID)),
    missingItems: {
      log: new MissingItemsLog(store, LOCAL_TENANT_ID, new AuditLog(store, LOCAL_TENANT_ID)),
      exporter: { pickSavePath, renderPdf: printHtmlToPdf, businessName: () => appearance.read().businessName || UNNAMED_BUSINESS },
    },
    customers,
    club,
    accounts: {
      accounts,
      layaways,
      customers,
      printer,
      ticketDesign: () => tools.ticketDesign(),
      businessName: () => appearance.read().businessName || UNNAMED_BUSINESS,
    },
    // Quotes never touch stock, sales or the cash; they become a sale only when one is collected from them (F2-07).
    quotes: {
      book: new QuoteBook(store, LOCAL_TENANT_ID, {
        catalog,
        audit: new AuditLog(store, LOCAL_TENANT_ID),
        authorizeOwnerPin: (pin) => auth.authorizeWithOwnerPin(pin),
      }),
      printer,
      ticketDesign: () => tools.ticketDesign(),
      businessName: () => appearance.read().businessName || UNNAMED_BUSINESS,
    },
    traceability,
    transfers,
    dining,
    // A repair folio shares the prefix of the card folio and its register segment, with its own series and counter; a
    // deposit enters today's drawer as a cash entry (F2-17, F2-19, ADR 0132).
    repairs: {
      book: repairBook,
      photos: repairPhotos,
      cardFolios,
      printer,
      ticketDesign: () => tools.ticketDesign(),
      businessName: () => appearance.read().businessName || UNNAMED_BUSINESS,
    },
    catalogExporter: new CatalogExporter({
      reader: new CatalogReader(store, LOCAL_TENANT_ID),
      gate: new OwnerGate(auth, new AuditLog(store, LOCAL_TENANT_ID)),
      audit: new AuditLog(store, LOCAL_TENANT_ID),
      pickSavePath,
      renderPdf: printLandscapePdf,
      businessName: () => appearance.read().businessName || UNNAMED_BUSINESS,
    }),
    // The ticket of each cash cut reads its sales through «Resumen», so both always agree (E1-69, ADR 0099).
    cutTicket: {
      reader: new CutReportReader(store, LOCAL_TENANT_ID, dashboard),
      // Corrections to a cut are new rows; the cut and its session never change (E1-78, ADR 0112).
      revisions: new CutRevisions(store, LOCAL_TENANT_ID, new OwnerGate(auth, new AuditLog(store, LOCAL_TENANT_ID)), new AuditLog(store, LOCAL_TENANT_ID)),
      settings: tools,
      printer,
      printLog: new CutTicketPrintLog(store, LOCAL_TENANT_ID, new AuditLog(store, LOCAL_TENANT_ID)),
      businessName: () => appearance.read().businessName || UNNAMED_BUSINESS,
      pickSavePath,
      renderPdf: printHtmlToPdf,
    },
    reportExporter: new ReportExporter({
      view: dashboard,
      reader: new ReportReader(store, LOCAL_TENANT_ID),
      gate: new OwnerGate(auth, new AuditLog(store, LOCAL_TENANT_ID)),
      audit: new AuditLog(store, LOCAL_TENANT_ID),
      pickSavePath,
      renderPdf: (html, footerText) => printPagedPdf(html, { landscape: false, footerText }),
      businessName: () => appearance.read().businessName || UNNAMED_BUSINESS,
      accent: () => appearance.read().accent,
    }),
  });
  const registerWindow = await openMainWindow(rendererEntry, PRELOAD_PATH);
  // Closing with the cash open asks first, and the main process decides it (E1-54, ADR 0070).
  guardWindowClose(
    registerWindow,
    new ExitGuard({
      openSession: () => cashStore.findOpen(auth.workDay()),
      currentUserId: () => auth.currentUser()?.id ?? null,
      audit: new AuditLog(store, LOCAL_TENANT_ID),
      askScreen: () => {
        registerWindow.show();
        registerWindow.focus();
        registerWindow.webContents.send(EXIT_CHANNELS.requested);
      },
      closeWindow: () => registerWindow.close(),
    }),
  );
}

// Only one register runs at a time: a second copy started while the first migrates would fight over the database
// (ADR 0108). The later copy brings the running one forward and quits before opening anything.
if (claimSingleInstance(app, () => BrowserWindow.getAllWindows()[0])) {
  start().catch((error: unknown) => {
    console.error('The register failed to start', error);
    app.exit(1);
  });
} else {
  app.quit();
}
