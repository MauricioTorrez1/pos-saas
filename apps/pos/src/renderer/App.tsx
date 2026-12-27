import { useCallback, useEffect, useMemo, useState, type ReactElement } from 'react';

import { DEFAULT_APPEARANCE, type Appearance } from '../shared/appearance';
import type { UserSummary } from '../shared/auth';
import type { AuthState, PosApi } from '../shared/pos-api';
import type { PricingApi } from '../shared/pricing';
import type { ProductAdminApi } from '../shared/product-admin';
import { comboLabel, DEFAULT_KEYMAP, type KeyAction, type Keymap, type ToolsApi } from '../shared/register-tools';
import type { CatalogExportApi } from '../shared/catalog-export';
import type { ExpensesApi } from '../shared/expenses';
import type { MissingItemsApi } from '../shared/missing-items';
import type { QuotesApi } from '../shared/quotes';
import type { RepairPhotosApi } from '../shared/repair-photos';
import type { RepairsApi } from '../shared/repairs';
import type { SupplierCatalogApi } from '../shared/supplier-catalog';
import type { PurchasingApi } from '../shared/supplier-order';
import type { ReceivingApi } from '../shared/fast-receiving';
import { shouldOfferReview, type OrderReviewApi, type OrderReviewStatus } from '../shared/order-review';
import { LinkReviewOffer } from './purchasing/LinkReviewOffer';
import { OrderReviewDialog } from './purchasing/OrderReviewDialog';
import { applyAppearance } from './appearance/apply-appearance';
import { AppearanceDialog } from './appearance/AppearanceDialog';
import { captureDayLabel } from '../shared/capture-day';
import type { CashStatus } from '../shared/cash-api';
import type { DashboardApi } from '../shared/dashboard-api';
import type { ExitApi } from '../shared/exit-api';
import { ExitDialog } from './exit/ExitDialog';
import { DashboardDialog } from './dashboard/DashboardDialog';
import type { DaySaleAction } from './dashboard/DaySalesTab';
import { AdminDialog } from './admin/AdminDialog';
import { LoginScreen } from './auth/LoginScreen';
import { CashDialog, type CashDialogMode } from './cash/CashDialog';
import { ReturnDialog } from './returns/ReturnDialog';
import { PendingSaleDialog } from './recovery/PendingSaleDialog';
import { usePendingSales } from './recovery/use-pending-sales';
import { MissingItemsDialog } from './missing/MissingItemsDialog';
import { MissingCostsDialog, missingCostsApiOf } from './products/MissingCostsDialog';
import { QuotesDialog, type ReadyQuote } from './quotes/QuotesDialog';
import { RepairsDialog } from './repairs/RepairsDialog';
import { CustomersDialog } from './customers/CustomersDialog';
import type { CustomersApi } from '../shared/customers';
import type { AccountsApi, LayawaysApi } from '../shared/accounts';
import { LayawaysDialog } from './layaways/LayawaysDialog';
import { ReceivablesDialog } from './layaways/ReceivablesDialog';
import { ClubDialog } from './club/ClubDialog';
import type { ClubApi } from '../shared/club';
import type { TraceabilityApi } from '../shared/traceability';
import type { TransfersApi } from '../shared/branches';
import type { CloudApi } from '../shared/cloud-link';
import { ReceivingDialog } from './purchasing/ReceivingDialog';
import { SupplierOrderDialog } from './purchasing/SupplierOrderDialog';
import { SaleScreen } from './sale/SaleScreen';
import { SalesHistoryDialog } from './tools/SalesHistoryDialog';
import { SettingsDialog } from './tools/SettingsDialog';
import { buildMenuSlots } from './header/menu-groups';
import { RegisterMenuBar } from './header/RegisterMenuBar';
import { CompactNotice } from './ui/CompactNotice';
import { ExpiryNotice } from './products/ExpiryNotice';
import { TransfersDialog } from './branches/TransfersDialog';
import { TablesDialog } from './dining/TablesDialog';
import type { DiningApi, TableCharge } from '../shared/dining';
import { TransfersNotice } from './branches/TransfersNotice';

type AppInfoState = { status: 'loading' } | { status: 'ready'; version: string } | { status: 'failed' };

const UNNAMED_REGISTER = 'Caja';
const SHIFT_MOMENT = new Intl.DateTimeFormat('es-MX', { dateStyle: 'short', timeStyle: 'short' });
const SHIFT_TIME = new Intl.DateTimeFormat('es-MX', { timeStyle: 'short' });
const SHIFT_DAY_AND_TIME = new Intl.DateTimeFormat('es-MX', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

/**
 * Says when the shift opened in as few words as fit the top bar (E1-67): the hour alone when it opened today, and the
 * day too when it comes from an earlier one. The full date and hour stay in the tooltip.
 *
 * @param openedAt when the cash was opened, as an ISO instant
 * @param now the present moment, for tests
 * @returns the moment, such as `10:15 a.m.` or `7 dic, 10:15 a.m.`
 */
export function shiftMomentLabel(openedAt: string, now: Date = new Date()): string {
  const opened = new Date(openedAt);
  return opened.toDateString() === now.toDateString() ? SHIFT_TIME.format(opened) : SHIFT_DAY_AND_TIME.format(opened);
}

/** The lookup box of the sale, where the keyboard goes back after a menu closes. */
function focusLookup(): void {
  window.setTimeout(() => {
    if (document.querySelector("dialog[open], [role='menu']") === null) {
      document.querySelector<HTMLInputElement>('.lookup-input')?.focus();
    }
  });
}

/**
 * Where a request to close the register stands: nobody is closing, the question is showing, or the person chose to make
 * the cut first (E1-54).
 */
type ExitFlow = { readonly kind: 'idle' } | { readonly kind: 'asking'; readonly openedBy: string | null } | { readonly kind: 'cutting' };

const NOT_EXITING: ExitFlow = { kind: 'idle' };

/** The keys that never change, because the scanner and the hands of the cashier count on them. */
const FIXED_SHORTCUTS: readonly { readonly keys: string; readonly action: string }[] = [
  { keys: 'Enter', action: 'Agregar' },
  { keys: '↑ ↓', action: 'Moverse' },
  { keys: '+ −', action: 'Cantidad' },
  { keys: '12 *', action: 'Varias piezas' },
  { keys: 'Supr', action: 'Quitar' },
  { keys: 'Esc', action: 'Limpiar' },
];

/** The actions the footer reminds of, with the name it shows for each. The rest have a button in the header. */
const FOOTER_ACTIONS: readonly { readonly action: KeyAction; readonly label: string }[] = [
  { action: 'checkout', label: 'Cobrar' },
  { action: 'misc', label: 'Varios' },
  { action: 'linePrice', label: 'Precio' },
  { action: 'cancelSale', label: 'Cancelar venta' },
  { action: 'newProduct', label: 'Producto nuevo' },
  { action: 'productPanel', label: 'Producto' },
  { action: 'supplierOrder', label: 'Pedido' },
  { action: 'reprint', label: 'Reimprimir' },
];

interface AppProps {
  readonly posApi: PosApi;
  /** Changing the price of a product (E1-39). Without it, the register offers no price change. */
  readonly pricingApi?: PricingApi;
  /** Adding products that are not in the catalog (E1-42). Without it, the register offers no product form. */
  readonly productApi?: ProductAdminApi;
  /** The summary of the business (E1-45). Without it, the register offers no summary. */
  readonly dashboardApi?: DashboardApi;
  /** Orders to suppliers (E1-44). Without it, the register offers no purchase order. */
  readonly purchasingApi?: PurchasingApi;
  /** The fast receiving panel (E1-77). Without it, the register offers no «Recibir mercancía». */
  readonly receivingApi?: ReceivingApi;
  /** The order-day review (E1-70). Without it, the register never offers the review. */
  readonly orderReviewApi?: OrderReviewApi;
  /** Bridge for the price lists of the suppliers, only for the owner. */
  readonly catalogApi?: SupplierCatalogApi;
  /** The log of what customers ask for and the store does not carry (E1-49). Without it, the register offers no log. */
  readonly missingApi?: MissingItemsApi;
  /** Saves the whole catalog as a file (E1-55). Without it, the administration does not offer it. */
  readonly catalogExportApi?: CatalogExportApi;
  /** The keys, the ticket, the printer and the list of sales. Without it, the register keeps its keys and offers no settings. */
  readonly toolsApi?: ToolsApi;
  /** Closing the register with the cash open (E1-54). Without it, closing never asks. */
  readonly exitApi?: ExitApi;
  /** The operating expenses (E1-56). Without it, the summary has no «Gastos» tab. */
  readonly expensesApi?: ExpensesApi;
  /** The quotes (F2-07). Without it, the register offers no quotes. */
  readonly quotesApi?: QuotesApi;
  /** The repair orders (F2-17, F2-19). Without it, the register offers no repairs. */
  readonly repairsApi?: RepairsApi;
  /** The photos of the repairs (F2-18). Without it, an order shows no photos. */
  readonly repairPhotosApi?: RepairPhotosApi;
  readonly customersApi?: CustomersApi;
  /** The customer accounts (F2-09, F2-10). Without it, nobody buys on credit. */
  readonly accountsApi?: AccountsApi;
  /** The layaways (F2-08). Without it, the register offers none. */
  readonly layawaysApi?: LayawaysApi;
  /** Bridge for the tradesmen club (F2-06). */
  readonly clubApi?: ClubApi;
  /** Lots, serials and expiry of controlled products (F4-16, F4-17). */
  readonly traceabilityApi?: TraceabilityApi;
  /** Transfers between the branches of the business (F4-06). */
  readonly transfersApi?: TransfersApi;
  /** The tables and kitchen tickets of a restaurant (F4-19). */
  readonly diningApi?: DiningApi;
  /** «Conectar a la nube» in Administración (E1-82). Without it, the administration does not offer it. */
  readonly cloudApi?: CloudApi;
}

/**
 * The register. It receives the bridge as a prop, so it never touches what lies behind it. It shows the sign-in until a
 * person enters, and the register screen after that.
 *
 * @param props.posApi bridge to the main process
 * @param props.pricingApi bridge for changing prices, when the register offers it
 * @param props.productApi bridge for adding products, when the register offers it
 * @param props.dashboardApi bridge for the summary of the business, when the register offers it
 * @param props.purchasingApi bridge for the orders to suppliers, when the register offers it
 * @param props.receivingApi bridge for the fast receiving panel, when the register offers it
 * @param props.orderReviewApi bridge for the order-day review, when the register offers it
 * @param props.toolsApi bridge for the settings and the list of sales, when the register offers them
 * @param props.exitApi bridge for closing the register with the cash open
 * @param props.expensesApi bridge for the operating expenses, when the register offers them
 * @param props.catalogExportApi bridge to export the whole catalog, when the register offers it
 * @param props.quotesApi bridge for the quotes, when the register offers them
 * @param props.repairsApi bridge for the repair orders, when the register offers them
 * @param props.customersApi bridge for the customers, when the register offers them
 * @param props.accountsApi bridge for the customer accounts
 * @param props.layawaysApi bridge for the layaways
 * @param props.clubApi bridge for the tradesmen club
 * @param props.traceabilityApi bridge for lots, serials and expiry
 * @param props.transfersApi bridge for the transfers between branches
 * @param props.cloudApi bridge to connect the register to the cloud
 * @returns the screen
 */
export function App({ posApi, pricingApi, productApi, dashboardApi, purchasingApi, receivingApi, orderReviewApi, catalogApi, toolsApi, missingApi, exitApi, catalogExportApi, expensesApi, quotesApi, repairsApi, repairPhotosApi, customersApi, accountsApi, layawaysApi, clubApi, traceabilityApi, transfersApi, diningApi, cloudApi }: AppProps): ReactElement {
  const [appearance, setAppearance] = useState<Appearance>(DEFAULT_APPEARANCE);
  const [authState, setAuthState] = useState<AuthState | null>(null);
  const [authFailed, setAuthFailed] = useState(false);
  const [exitFlow, setExitFlow] = useState<ExitFlow>(NOT_EXITING);

  useEffect(() => {
    if (exitApi === undefined) {
      return undefined;
    }
    return exitApi.onExitRequested(() => {
      // Said at once, so the main process knows the screen is alive and does not take a second close as a frozen screen.
      void exitApi.answerExit('received');
      const ask = (openedBy: string | null): void => setExitFlow((flow) => (flow.kind === 'cutting' ? flow : { kind: 'asking', openedBy }));
      posApi.getCashStatus().then(
        (status) => ask(status.session?.openedBy ?? null),
        () => ask(null),
      );
    });
  }, [exitApi, posApi]);

  const answerExit = useCallback(
    (answer: 'leave_open' | 'cut_done' | 'cancel') => {
      setExitFlow(NOT_EXITING);
      void exitApi?.answerExit(answer);
    },
    [exitApi],
  );
  const exitCut = useMemo(() => ({ onDone: () => answerExit('cut_done'), onCancel: () => answerExit('cancel') }), [answerExit]);

  useEffect(() => {
    posApi.getAppearance().then(setAppearance, (error: unknown) => {
      // Selling matters more than colors, so the register goes on with the default look.
      console.error('Could not read the appearance', error);
    });
  }, [posApi]);

  useEffect(() => applyAppearance(appearance), [appearance]);

  const loadAuthState = useCallback(() => {
    posApi.getAuthState().then(setAuthState, () => setAuthFailed(true));
  }, [posApi]);

  useEffect(loadAuthState, [loadAuthState]);

  const signOut = useCallback(() => {
    posApi.logout().then(loadAuthState, loadAuthState);
  }, [posApi, loadAuthState]);

  if (authFailed) {
    return (
      <p className="notice" role="alert">
        No se pudo abrir la caja. Reiníciala y, si sigue igual, avísale a soporte.
      </p>
    );
  }
  if (authState === null) {
    return <div className="register" aria-busy="true" />;
  }
  const exitDialog =
    exitFlow.kind === 'asking' ? (
      <ExitDialog
        openedBy={exitFlow.openedBy}
        needsSignIn={authState.current === null}
        onCut={() => setExitFlow({ kind: 'cutting' })}
        onLeaveOpen={() => answerExit('leave_open')}
        onCancel={() => answerExit('cancel')}
      />
    ) : null;
  if (authState.current === null) {
    return (
      <>
        {exitFlow.kind === 'cutting' && (
          <div className="register-notices">
            <CompactNotice tone="warning" label="Corte antes de cerrar" text="Entra con tu PIN para hacer el corte de caja." details="Al terminarlo, la caja se cierra." />
          </div>
        )}
        <LoginScreen posApi={posApi} authState={authState} onSignedIn={loadAuthState} />
        {exitDialog}
      </>
    );
  }
  return (
    <>
      <RegisterScreen
      posApi={posApi}
      {...(pricingApi === undefined ? {} : { pricingApi })}
      {...(productApi === undefined ? {} : { productApi })}
      {...(dashboardApi === undefined ? {} : { dashboardApi })}
      {...(purchasingApi === undefined ? {} : { purchasingApi })}
      {...(receivingApi === undefined ? {} : { receivingApi })}
      {...(orderReviewApi === undefined ? {} : { orderReviewApi })}
      {...(catalogApi === undefined ? {} : { catalogApi })}
      {...(missingApi === undefined ? {} : { missingApi })}
      {...(catalogExportApi === undefined ? {} : { catalogExportApi })}
      {...(toolsApi === undefined ? {} : { toolsApi })}
      {...(expensesApi === undefined ? {} : { expensesApi })}
      {...(quotesApi === undefined ? {} : { quotesApi })}
      {...(repairsApi === undefined ? {} : { repairsApi })}
      {...(repairPhotosApi === undefined ? {} : { repairPhotosApi })}
      {...(customersApi === undefined ? {} : { customersApi })}
      {...(accountsApi === undefined ? {} : { accountsApi })}
      {...(layawaysApi === undefined ? {} : { layawaysApi })}
      {...(clubApi === undefined ? {} : { clubApi })}
      {...(traceabilityApi === undefined ? {} : { traceabilityApi })}
      {...(transfersApi === undefined ? {} : { transfersApi })}
      {...(diningApi === undefined ? {} : { diningApi })}
      {...(cloudApi === undefined ? {} : { cloudApi })}
      user={authState.current}
      captureDay={authState.captureDay ?? null}
      appearance={appearance}
      onAppearanceSaved={setAppearance}
      onSignOut={signOut}
      isExiting={exitFlow.kind === 'asking'}
      {...(exitFlow.kind === 'cutting' ? { exitCut } : {})}
      />
      {exitDialog}
    </>
  );
}

interface RegisterScreenProps {
  readonly posApi: PosApi;
  readonly pricingApi?: PricingApi;
  readonly productApi?: ProductAdminApi;
  readonly dashboardApi?: DashboardApi;
  readonly purchasingApi?: PurchasingApi;
  readonly receivingApi?: ReceivingApi;
  readonly orderReviewApi?: OrderReviewApi;
  /** Bridge for the price lists of the suppliers, only for the owner. */
  readonly catalogApi?: SupplierCatalogApi;
  /** The log of what customers ask for and the store does not carry (E1-49). Without it, the register offers no log. */
  readonly missingApi?: MissingItemsApi;
  readonly catalogExportApi?: CatalogExportApi;
  readonly toolsApi?: ToolsApi;
  readonly expensesApi?: ExpensesApi;
  readonly quotesApi?: QuotesApi;
  readonly repairsApi?: RepairsApi;
  readonly repairPhotosApi?: RepairPhotosApi;
  readonly customersApi?: CustomersApi;
  readonly accountsApi?: AccountsApi;
  readonly layawaysApi?: LayawaysApi;
  /** Bridge for the tradesmen club (F2-06). */
  readonly clubApi?: ClubApi;
  readonly traceabilityApi?: TraceabilityApi;
  readonly transfersApi?: TransfersApi;
  /** The tables and kitchen tickets of a restaurant (F4-19). */
  readonly diningApi?: DiningApi;
  readonly cloudApi?: CloudApi;
  readonly user: UserSummary;
  /** The past day this session captures, or null when it sells today (E1-60). */
  readonly captureDay: string | null;
  readonly appearance: Appearance;
  readonly onAppearanceSaved: (appearance: Appearance) => void;
  readonly onSignOut: () => void;
  /** True while the question about closing holds the keyboard. */
  readonly isExiting: boolean;
  /** Set while the person makes the cut before closing the register. */
  readonly exitCut?: { readonly onDone: () => void; readonly onCancel: () => void };
}

function RegisterScreen({ posApi, pricingApi, productApi, dashboardApi, purchasingApi, receivingApi, orderReviewApi, catalogApi, toolsApi, missingApi, catalogExportApi, expensesApi, quotesApi, repairsApi, repairPhotosApi, customersApi, accountsApi, layawaysApi, clubApi, traceabilityApi, transfersApi, diningApi, cloudApi, user, captureDay, appearance, onAppearanceSaved, onSignOut, isExiting, exitCut }: RegisterScreenProps): ReactElement {
  const [appInfo, setAppInfo] = useState<AppInfoState>({ status: 'loading' });
  const [isEditingAppearance, setIsEditingAppearance] = useState(false);
  const [cash, setCash] = useState<CashStatus | null>(null);
  const [isEditingCash, setIsEditingCash] = useState(false);
  const [cashMode, setCashMode] = useState<CashDialogMode>('normal');
  const [isReturning, setIsReturning] = useState(false);
  const [isAdministering, setIsAdministering] = useState(false);
  const [isViewingDashboard, setIsViewingDashboard] = useState(false);
  // Where the orders to suppliers were opened from, so closing them goes back there.
  const [ordering, setOrdering] = useState<'sale' | 'admin' | null>(null);
  const [isReceiving, setIsReceiving] = useState(false);
  const canReceive = receivingApi !== undefined && purchasingApi !== undefined;
  const [keymap, setKeymap] = useState<Keymap>(DEFAULT_KEYMAP);
  const [isEditingSettings, setIsEditingSettings] = useState(false);
  const [isViewingSales, setIsViewingSales] = useState(false);
  /** The folio «Ventas del día» handed to «Ventas» or «Devolución», or empty. */
  const [saleFolio, setSaleFolio] = useState('');
  // What the log of missing items opened with: null while it is closed.
  const [missingFor, setMissingFor] = useState<string | null>(null);
  const [isViewingQuotes, setIsViewingQuotes] = useState(false);
  const [isViewingRepairs, setIsViewingRepairs] = useState(false);
  const [isViewingTransfers, setIsViewingTransfers] = useState(false);
  const [transfersChanged, setTransfersChanged] = useState(0);
  // The quote taken to the register, until the sale screen rings it up.
  const [incomingQuote, setIncomingQuote] = useState<ReadyQuote | null>(null);
  // The tables are offered only once the owner turned the restaurant module on (F4-19, ADR 0158).
  const [isDiningEnabled, setIsDiningEnabled] = useState(false);
  const [isViewingTables, setIsViewingTables] = useState(false);
  const [incomingTable, setIncomingTable] = useState<TableCharge | null>(null);
  useEffect(() => {
    if (diningApi === undefined) {
      return undefined;
    }
    const read = (): void => {
      diningApi
        .overview()
        .then((overview) => setIsDiningEnabled(overview.enabled))
        .catch(() => setIsDiningEnabled(false));
    };
    read();
    const timer = window.setInterval(read, 60_000);
    return () => window.clearInterval(timer);
  }, [diningApi]);
  // The products without cost and their walk-through (E1-76), opened from «Inventario» or its key.
  const [isReviewingCosts, setIsReviewingCosts] = useState(false);
  const missingCostsApi = missingCostsApiOf(productApi);
  const pendingSales = usePendingSales(posApi);
  const hasPendingSales = pendingSales.sales.length > 0;
  const isOwner = user.role === 'owner';
  const review = useOrderReview(orderReviewApi, user, cash?.session != null);
  // The draft the review hands to the orders, to review and send it.
  const [orderToOpen, setOrderToOpen] = useState<string | undefined>(undefined);

  useEffect(() => {
    posApi.getAppInfo().then(
      ({ version }) => setAppInfo({ status: 'ready', version }),
      () => setAppInfo({ status: 'failed' }),
    );
  }, [posApi]);

  useEffect(() => {
    // Selling matters more than the keys, so a keymap that cannot be read leaves the ones the register was born with.
    toolsApi?.getKeymap().then(setKeymap, () => undefined);
  }, [toolsApi]);

  const refreshCash = useCallback(() => {
    posApi.getCashStatus().then(setCash, () => setCash(null));
  }, [posApi]);

  // A closed register cannot sell, so the first thing a person sees after signing in is the opening float (E1-54). An open
  // register, from another shift or from before a restart, is not asked again. It also leaves the dialog alone: the cashier
  // may have asked for it (F3) before the first answer came, and that answer must not close it.
  useEffect(() => {
    posApi.getCashStatus().then(
      (status) => {
        setCash(status);
        if (status.session === null) {
          setCashMode('opening');
          setIsEditingCash(true);
        }
      },
      () => setCash(null),
    );
  }, [posApi]);

  const openCash = useCallback(() => {
    setCashMode('normal');
    setIsEditingCash(true);
  }, []);
  // In the opening, closing the dialog is «Solo administrar», which only the owner is offered.
  const closeCash = useCallback(() => setIsEditingCash(false), []);
  const openAdmin = useCallback(() => setIsAdministering(isOwner), [isOwner]);
  const closeAdmin = useCallback(() => setIsAdministering(false), []);
  const openDashboard = useCallback(() => setIsViewingDashboard(dashboardApi !== undefined), [dashboardApi]);
  const closeDashboard = useCallback(() => setIsViewingDashboard(false), []);
  // The administration closes when it hands over to the summary, so only one dialog has the keyboard.
  const openDashboardFromAdmin = useCallback(() => {
    setIsAdministering(false);
    openDashboard();
  }, [openDashboard]);
  const openOrders = useCallback(() => {
    setOrderToOpen(undefined);
    setOrdering('sale');
  }, []);
  const startReviewFromOrders = useCallback(() => {
    setOrdering(null);
    review.open();
  }, [review]);
  const openOrderFromReview = useCallback(
    (orderId: string) => {
      review.close();
      setOrderToOpen(orderId);
      setOrdering('sale');
    },
    [review],
  );
  const openReceiving = useCallback(() => setIsReceiving(canReceive), [canReceive]);
  const closeReceiving = useCallback(() => setIsReceiving(false), []);
  const openOrdersFromAdmin = useCallback(() => {
    setIsAdministering(false);
    setOrdering('admin');
  }, []);
  const closeOrders = useCallback(() => {
    setIsAdministering(ordering === 'admin' && isOwner);
    setOrdering(null);
  }, [ordering, isOwner]);
  const openSettings = useCallback(() => setIsEditingSettings(isOwner && toolsApi !== undefined), [isOwner, toolsApi]);
  const closeSettings = useCallback(() => setIsEditingSettings(false), []);
  const openSales = useCallback(() => setIsViewingSales(toolsApi !== undefined), [toolsApi]);
  const closeSales = useCallback(() => {
    setIsViewingSales(false);
    setSaleFolio('');
  }, []);
  const openMissing = useCallback((text: string) => setMissingFor(missingApi === undefined ? null : text), [missingApi]);
  const closeMissing = useCallback(() => setMissingFor(null), []);
  const openMissingCosts = useCallback(() => setIsReviewingCosts(missingCostsApi !== undefined), [missingCostsApi]);
  const closeMissingCosts = useCallback(() => setIsReviewingCosts(false), []);
  const openQuotes = useCallback(() => setIsViewingQuotes(quotesApi !== undefined), [quotesApi]);
  const openRepairs = useCallback(() => setIsViewingRepairs(repairsApi !== undefined), [repairsApi]);
  const openTransfers = useCallback(() => setIsViewingTransfers(transfersApi !== undefined), [transfersApi]);
  const openTables = useCallback(() => setIsViewingTables(diningApi !== undefined && isDiningEnabled), [diningApi, isDiningEnabled]);
  const chargeTable = useCallback((charge: TableCharge) => {
    setIsViewingTables(false);
    setIncomingTable(charge);
  }, []);
  const takeIncomingTable = useCallback(() => setIncomingTable(null), []);
  const [isViewingCustomers, setIsViewingCustomers] = useState(false);
  const [isViewingLayaways, setIsViewingLayaways] = useState(false);
  const [isViewingReceivables, setIsViewingReceivables] = useState(false);
  const [isViewingClub, setIsViewingClub] = useState(false);
  const closeQuotes = useCallback(() => setIsViewingQuotes(false), []);
  const convertQuote = useCallback((quote: ReadyQuote) => {
    setIsViewingQuotes(false);
    setIncomingQuote(quote);
  }, []);
  const takeIncomingQuote = useCallback(() => setIncomingQuote(null), []);
  const markQuoteSold = useCallback(
    (quoteId: string, saleId: string) => {
      // The sale is already collected; a quote left open by a failure here is only a quote to cancel by hand.
      quotesApi?.markConverted({ quoteId, saleId }).catch((error: unknown) => console.error('Could not mark the quote as sold', error));
    },
    [quotesApi],
  );
  const key = (action: KeyAction): string => comboLabel(keymap[action]);
  const openReturns = useCallback(() => setIsReturning(true), []);
  const closeReturns = useCallback(() => {
    setIsReturning(false);
    setSaleFolio('');
  }, []);
  // From «Ventas del día» of «Resumen», a sale goes to the dialog that already guards its cancellation or its return (E1-68).
  const openSaleFromDashboard = useCallback(
    (folio: string, action: DaySaleAction) => {
      setIsViewingDashboard(false);
      setSaleFolio(folio);
      if (action === 'cancel') {
        setIsViewingSales(toolsApi !== undefined);
      } else {
        setIsReturning(true);
      }
    },
    [toolsApi],
  );
  const openCustomers = useCallback(() => setIsViewingCustomers(customersApi !== undefined), [customersApi]);
  const openLayaways = useCallback(() => setIsViewingLayaways(layawaysApi !== undefined), [layawaysApi]);
  const openReceivables = useCallback(() => setIsViewingReceivables(accountsApi !== undefined && isOwner), [accountsApi, isOwner]);
  const openClub = useCallback(() => setIsViewingClub(clubApi !== undefined), [clubApi]);
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  // The review of the products to link to the price lists, opened from its notice after the upgrade (E1-79).
  const [isReviewingLinks, setIsReviewingLinks] = useState(false);
  const [isReviewingExpiry, setIsReviewingExpiry] = useState(false);
  // The suggestion to withdraw cash can be closed, and comes back the next time the drawer is too full.
  const [isWithdrawDismissed, setIsWithdrawDismissed] = useState(false);
  const dismissWithdraw = useCallback(() => setIsWithdrawDismissed(true), []);
  const shouldWithdraw = cash?.shouldWithdraw === true;
  useEffect(() => {
    if (!shouldWithdraw) {
      setIsWithdrawDismissed(false);
    }
  }, [shouldWithdraw]);

  const menuSlots = useMemo(() => {
    const offered: Partial<Record<KeyAction, boolean>> = {
      salesHistory: toolsApi !== undefined,
      returns: true,
      quotes: quotesApi !== undefined,
      repairs: repairsApi !== undefined,
      layaways: layawaysApi !== undefined,
      customers: customersApi !== undefined,
      receivables: accountsApi !== undefined && isOwner,
      club: clubApi !== undefined,
      missingItems: missingApi !== undefined,
      missingCosts: missingCostsApi !== undefined,
      supplierOrder: purchasingApi !== undefined,
      receiveGoods: canReceive,
      transfers: transfersApi !== undefined,
      tables: diningApi !== undefined && isDiningEnabled,
      cash: true,
      admin: isOwner,
      dashboard: dashboardApi !== undefined,
      settings: isOwner && toolsApi !== undefined,
      appearance: isOwner,
      signOut: true,
    };
    return buildMenuSlots((action) => offered[action] === true);
  }, [toolsApi, quotesApi, repairsApi, layawaysApi, customersApi, accountsApi, clubApi, missingApi, missingCostsApi, purchasingApi, canReceive, transfersApi, diningApi, isDiningEnabled, dashboardApi, isOwner]);

  // Only the owner changes how the register looks, and the main process refuses anyone else.
  const openAppearance = useCallback(() => setIsEditingAppearance(isOwner), [isOwner]);
  const closeAppearance = useCallback(() => setIsEditingAppearance(false), []);

  const menuActions: Partial<Record<KeyAction, () => void>> = {
    salesHistory: openSales,
    returns: openReturns,
    quotes: openQuotes,
    repairs: openRepairs,
    layaways: openLayaways,
    customers: openCustomers,
    receivables: openReceivables,
    club: openClub,
    missingItems: () => openMissing(''),
    missingCosts: openMissingCosts,
    supplierOrder: openOrders,
    receiveGoods: openReceiving,
    transfers: openTransfers,
    tables: openTables,
    cash: openCash,
    admin: openAdmin,
    dashboard: openDashboard,
    settings: openSettings,
    appearance: openAppearance,
    signOut: onSignOut,
  };
  const runMenuAction = (action: KeyAction): void => {
    menuActions[action]?.();
    focusLookup();
  };

  const saveAppearance = async (updated: Appearance): Promise<void> => {
    await posApi.saveAppearance(updated);
    onAppearanceSaved(updated);
    setIsEditingAppearance(false);
  };

  return (
    <div className="register">
      <header className="register-header">
        <h1>{appearance.businessName || UNNAMED_REGISTER}</h1>
        <p className="register-user" aria-label="Persona en la caja">
          {user.name}
        </p>
        <p className="register-cash" data-open={cash?.session !== null && cash !== null} aria-label="Estado de la caja">
          {cash === null ? '' : cash.session === null ? 'Caja cerrada' : 'Caja abierta'}
        </p>
        {cash?.session != null && (
          <p className="register-shift" aria-label="Turno de caja" title={`Abrió ${cash.session.openedBy} · ${SHIFT_MOMENT.format(new Date(cash.session.openedAt))}`}>
            Abrió {cash.session.openedBy} · {shiftMomentLabel(cash.session.openedAt)}
          </p>
        )}
        {/* Out of the tab order: the keys are the keyboard route, and Tab must not pull a scan out of the lookup box. */}
        <RegisterMenuBar slots={menuSlots} keyLabel={key} onChoose={runMenuAction} onOpenChange={setIsMenuOpen} onDismiss={focusLookup} />
      </header>
      <div className="register-notices">
        {captureDay !== null && (
          <CompactNotice
            tone="critical"
            label="Captura atrasada"
            text={`Capturando ventas del ${captureDayLabel(captureDay)}.`}
            details="No cobres aquí las ventas de hoy: sal y entra con «Hoy»."
          />
        )}
        {cash !== null && cash.session === null && !isEditingCash && exitCut === undefined && (
          <CompactNotice
            tone="critical"
            label="Caja sin abrir"
            text={`${isOwner ? 'Solo administrar: l' : 'L'}a caja no está abierta y no se puede cobrar.`}
            action={{ label: 'Abrir caja', keyLabel: key('cash'), onClick: openCash }}
          />
        )}
        {review.shouldOffer && (
          <CompactNotice
            tone="warning"
            label="Día de pedido"
            text={`Hoy toca revisar el pedido: ${review.pendingCount} producto${review.pendingCount === 1 ? '' : 's'} en su mínimo o agotado${review.pendingCount === 1 ? '' : 's'}.`}
            details="Es uno por uno, con Sí o No. Puedes seguir vendiendo y abrirlo cuando haya calma."
            action={{ label: 'Revisar pedido', onClick: review.open }}
            secondaryAction={{ label: 'Recordarme más tarde', onClick: review.snooze }}
          />
        )}
        {isOwner && catalogApi?.linkReview !== undefined && <LinkReviewOffer api={catalogApi.linkReview} onOpenChange={setIsReviewingLinks} />}
        {traceabilityApi !== undefined && <ExpiryNotice api={traceabilityApi} isOwner={isOwner} onOpenChange={setIsReviewingExpiry} />}
        {transfersApi !== undefined && <TransfersNotice api={transfersApi} refreshKey={transfersChanged} onOpen={openTransfers} />}
        {shouldWithdraw && !isWithdrawDismissed && (
          <CompactNotice
            tone="warning"
            label="Retiro sugerido"
            text="Hay mucho efectivo en el cajón."
            details={`Haz un retiro parcial cuando puedas (${key('cash')}). Puedes seguir vendiendo.`}
            onDismiss={dismissWithdraw}
          />
        )}
      </div>
      <SaleScreen
        posApi={posApi}
        {...(pricingApi === undefined ? {} : { pricingApi })}
        {...(productApi === undefined ? {} : { productApi })}
        isKeyboardElsewhere={isExiting || exitCut !== undefined || isEditingAppearance || hasPendingSales || isEditingCash || isReturning || isAdministering || isViewingDashboard || ordering !== null || isEditingSettings || isViewingSales || missingFor !== null || isReviewingCosts || isViewingQuotes || isViewingRepairs || isViewingTransfers || isViewingTables || isViewingCustomers || isViewingLayaways || isViewingReceivables || isViewingClub || review.isOpen || isMenuOpen || isReviewingLinks || isReviewingExpiry}
        isOwner={isOwner}
        onOpenAppearance={openAppearance}
        onSignOut={onSignOut}
        onOpenCash={openCash}
        onOpenReturns={openReturns}
        onOpenAdmin={openAdmin}
        {...(dashboardApi === undefined ? {} : { onOpenDashboard: openDashboard })}
        {...(purchasingApi === undefined ? {} : { onOpenSupplierOrder: openOrders, purchasingApi })}
        {...(canReceive ? { onOpenReceiving: openReceiving } : {})}
        {...(catalogApi === undefined ? {} : { catalogApi })}
        {...(missingApi === undefined ? {} : { onOpenMissingItems: openMissing })}
        {...(missingCostsApi === undefined ? {} : { onOpenMissingCosts: openMissingCosts })}
        {...(repairsApi === undefined ? {} : { onOpenRepairs: openRepairs })}
        {...(transfersApi === undefined ? {} : { onOpenTransfers: openTransfers })}
        {...(diningApi === undefined ? {} : { onOpenTables: openTables, incomingTable, onIncomingTableTaken: takeIncomingTable, onTableSold: openTables })}
        {...(quotesApi === undefined ? {} : { onOpenQuotes: openQuotes, incomingQuote, onIncomingQuoteTaken: takeIncomingQuote, onQuoteSold: markQuoteSold })}
        {...(customersApi === undefined ? {} : { customersApi, user, onOpenCustomers: openCustomers })}
        {...(accountsApi === undefined ? {} : { accountsApi, onOpenReceivables: openReceivables })}
        {...(layawaysApi === undefined ? {} : { layawaysApi, onOpenLayaways: openLayaways })}
        {...(clubApi === undefined ? {} : { clubApi, onOpenClub: openClub })}
        {...(traceabilityApi === undefined ? {} : { traceabilityApi })}
        onCashChanged={refreshCash}
        isCashOpen={cash === null || cash.session !== null}
        keymap={keymap}
        {...(toolsApi === undefined ? {} : { toolsApi, onOpenSettings: openSettings, onOpenSalesHistory: openSales })}
      />
      <footer className="register-footer">
        <ul className="shortcuts" aria-label="Atajos de teclado">
          {FIXED_SHORTCUTS.map(({ keys, action }) => (
            <li key={action}>
              <kbd>{keys}</kbd> {action}
            </li>
          ))}
          {FOOTER_ACTIONS.map(({ action, label }) => (
            <li key={action}>
              <kbd>{key(action)}</kbd> {label}
            </li>
          ))}
        </ul>
        {appInfo.status === 'ready' && <p className="version">Versión {appInfo.version}</p>}
        {appInfo.status === 'failed' && (
          <p className="version" role="alert">
            No se pudo leer la versión de la caja.
          </p>
        )}
        {pendingSales.couldNotRead && (
          <p className="version" role="alert">
            No se pudieron revisar las ventas pendientes. Reinicia la caja.
          </p>
        )}
      </footer>
      {isAdministering && !hasPendingSales && (
        <AdminDialog posApi={posApi} {...(pricingApi === undefined ? {} : { pricingApi })} {...(productApi === undefined ? {} : { productApi })} {...(dashboardApi === undefined ? {} : { onOpenDashboard: openDashboardFromAdmin })} {...(purchasingApi === undefined ? {} : { onOpenSupplierOrder: openOrdersFromAdmin })} {...(catalogExportApi === undefined ? {} : { catalogExportApi })} {...(cloudApi === undefined ? {} : { cloudApi })} onClose={closeAdmin} />
      )}
      {isViewingDashboard && !hasPendingSales && dashboardApi !== undefined && <DashboardDialog api={dashboardApi} user={user} onClose={closeDashboard} {...(toolsApi === undefined ? {} : { searchSales: (text: string) => toolsApi.listRecentSales(text) })} {...(expensesApi === undefined ? {} : { expensesApi })} printTicket={(saleId: string) => posApi.printSaleTicket(saleId)} onOpenSale={openSaleFromDashboard} {...(missingCostsApi === undefined ? {} : { missingCostsApi })} />}
      {ordering !== null && !hasPendingSales && purchasingApi !== undefined && (
        <SupplierOrderDialog
          api={purchasingApi}
          {...(catalogApi === undefined ? {} : { catalogApi })}
          {...(orderReviewApi === undefined ? {} : { reviewApi: orderReviewApi, onStartReview: startReviewFromOrders })}
          {...(orderToOpen === undefined ? {} : { initialOrderId: orderToOpen })}
          isOwner={isOwner}
          onClose={closeOrders}
        />
      )}
      {isReceiving && !hasPendingSales && receivingApi !== undefined && purchasingApi !== undefined && (
        <ReceivingDialog
          api={receivingApi}
          listSuppliers={() => purchasingApi.listSuppliers(false)}
          isOwner={isOwner}
          posApi={posApi}
          {...(productApi === undefined ? {} : { productApi })}
          {...(pricingApi === undefined ? {} : { pricingApi })}
          onClose={closeReceiving}
        />
      )}
      {review.isOpen && !hasPendingSales && orderReviewApi !== undefined && purchasingApi !== undefined && (
        <OrderReviewDialog api={orderReviewApi} listSuppliers={() => purchasingApi.listSuppliers(false)} isOwner={isOwner} onOpenOrder={openOrderFromReview} onClose={review.close} />
      )}
      {isEditingSettings && !hasPendingSales && toolsApi !== undefined && (
        <SettingsDialog toolsApi={toolsApi} keymap={keymap} onKeymapSaved={setKeymap} onClose={closeSettings} />
      )}
      {isViewingSales && !hasPendingSales && toolsApi !== undefined && (
        <SalesHistoryDialog posApi={posApi} toolsApi={toolsApi} isOwner={isOwner} onCancelled={refreshCash} onClose={closeSales} initialSearch={saleFolio} />
      )}
      {isReviewingCosts && !hasPendingSales && missingCostsApi !== undefined && <MissingCostsDialog productApi={missingCostsApi} isOwner={isOwner} onClose={closeMissingCosts} />}
      {missingFor !== null && !hasPendingSales && missingApi !== undefined && (
        <MissingItemsDialog api={missingApi} isOwner={isOwner} initialDescription={missingFor} onClose={closeMissing} />
      )}
      {isViewingCustomers && !hasPendingSales && customersApi !== undefined && (
        <CustomersDialog
          api={customersApi}
          user={user}
          onClose={() => setIsViewingCustomers(false)}
          {...(accountsApi === undefined ? {} : { accountsApi })}
          {...(clubApi === undefined ? {} : { clubApi })}
        />
      )}
      {isViewingLayaways && !hasPendingSales && layawaysApi !== undefined && (
        <LayawaysDialog api={layawaysApi} isOwner={isOwner} onClose={() => setIsViewingLayaways(false)} onChanged={refreshCash} />
      )}
      {isViewingReceivables && !hasPendingSales && accountsApi !== undefined && <ReceivablesDialog api={accountsApi} onClose={() => setIsViewingReceivables(false)} />}
      {isViewingClub && !hasPendingSales && clubApi !== undefined && (
        <ClubDialog api={clubApi} searchProducts={(text) => posApi.searchProducts(text)} isOwner={isOwner} onClose={() => setIsViewingClub(false)} />
      )}
      {isViewingQuotes && !hasPendingSales && quotesApi !== undefined && (
        <QuotesDialog posApi={posApi} quotesApi={quotesApi} user={user} {...(customersApi === undefined ? {} : { customersApi })} onConvert={convertQuote} onClose={closeQuotes} />
      )}
      {isViewingRepairs && !hasPendingSales && repairsApi !== undefined && (
        <RepairsDialog repairsApi={repairsApi} posApi={posApi} user={user} onClose={() => setIsViewingRepairs(false)} {...(traceabilityApi === undefined ? {} : { traceSerial: traceabilityApi.traceSerial })} {...(repairPhotosApi === undefined ? {} : { photosApi: repairPhotosApi })} />
      )}
      {isViewingTables && !hasPendingSales && diningApi !== undefined && (
        <TablesDialog
          api={diningApi}
          posApi={posApi}
          isOwner={isOwner}
          onCharge={chargeTable}
          onClose={() => {
            setIsViewingTables(false);
            focusLookup();
          }}
        />
      )}
      {isViewingTransfers && !hasPendingSales && transfersApi !== undefined && (
        <TransfersDialog
          api={transfersApi}
          posApi={posApi}
          isOwner={isOwner}
          onChanged={() => setTransfersChanged((count) => count + 1)}
          onClose={() => {
            setIsViewingTransfers(false);
            focusLookup();
          }}
        />
      )}
      {isReturning && !hasPendingSales && <ReturnDialog posApi={posApi} user={user} onReturned={refreshCash} onClose={closeReturns} initialFolio={saleFolio} />}
      {exitCut !== undefined && !hasPendingSales && cash !== null && (
        <CashDialog posApi={posApi} user={user} status={cash} onStatusChange={setCash} mode="exit_cut" onClose={exitCut.onCancel} onCutDone={exitCut.onDone} captureDay={captureDay} />
      )}
      {isEditingCash && exitCut === undefined && !hasPendingSales && cash !== null && (
        <CashDialog posApi={posApi} user={user} status={cash} onStatusChange={setCash} onClose={closeCash} mode={cashMode} onSignOut={onSignOut} captureDay={captureDay} />
      )}
      {isEditingAppearance && !hasPendingSales && (
        <AppearanceDialog saved={appearance} onPreview={applyAppearance} onSave={saveAppearance} onClose={closeAppearance} />
      )}
      {hasPendingSales && <PendingSaleDialog sales={pendingSales.sales} onAnswer={pendingSales.answer} />}
    </div>
  );
}

/** How long «Recordarme más tarde» hides the notice of the order-day review. */
export const REVIEW_SNOOZE_MS = 60 * 60 * 1000;

/** What the register knows and does about the order-day review. */
interface OrderReviewState {
  readonly shouldOffer: boolean;
  readonly pendingCount: number;
  readonly isOpen: boolean;
  readonly open: () => void;
  readonly close: () => void;
  readonly snooze: () => void;
}

/**
 * Follows the order-day review (E1-70): reads how today stands after the sign-in and whenever the cash opens or the review
 * closes, and decides whether the notice that offers it shows. «Recordarme más tarde» hides it for an hour.
 *
 * @param api the bridge of the review, when the register offers it
 * @param user the person signed in
 * @param isCashOpen whether the cash of the day is open
 * @returns the state and the actions of the review
 */
function useOrderReview(api: OrderReviewApi | undefined, user: UserSummary, isCashOpen: boolean): OrderReviewState {
  const [status, setStatus] = useState<OrderReviewStatus | null>(null);
  const [isOpen, setIsOpen] = useState(false);
  const [snoozedUntil, setSnoozedUntil] = useState(0);
  const [now, setNow] = useState(() => Date.now());

  const refresh = useCallback(() => {
    // The review never stops a sale, so a status that cannot be read only means no notice.
    api?.orderReviewStatus().then(setStatus, () => setStatus(null));
  }, [api]);

  useEffect(refresh, [refresh, isCashOpen]);

  useEffect(() => {
    if (snoozedUntil <= now) {
      return undefined;
    }
    const timer = window.setTimeout(() => setNow(Date.now()), snoozedUntil - now);
    return () => window.clearTimeout(timer);
  }, [snoozedUntil, now]);

  const open = useCallback(() => setIsOpen(api !== undefined), [api]);
  const close = useCallback(() => {
    setIsOpen(false);
    refresh();
  }, [refresh]);
  const snooze = useCallback(() => {
    const moment = Date.now();
    setNow(moment);
    setSnoozedUntil(moment + REVIEW_SNOOZE_MS);
  }, []);

  const shouldOffer = status !== null && !isOpen && snoozedUntil <= now && shouldOfferReview({ status, role: user.role, isCashOpen });
  return useMemo(() => ({ shouldOffer, pendingCount: status?.pendingCount ?? 0, isOpen, open, close, snooze }), [shouldOffer, status, isOpen, open, close, snooze]);
}
