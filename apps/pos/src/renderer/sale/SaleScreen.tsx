import { formatCents, formatUnitPriceE4 } from '@pos-saas/money';
import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState, type KeyboardEvent, type ReactElement } from 'react';

import { isComposed, type ModifierGroup } from '../../shared/composition';
import { isMiscLineId, MISC_LINE_ID_PREFIX, MISC_TAX_RATE_BP } from '../../shared/miscellaneous';
import { MAX_LOOKUP_TEXT_LENGTH, type CatalogProduct, type HeldCoupon, type PendingSale, type PosApi, type SavePendingSaleResult } from '../../shared/pos-api';
import type { SupplierCatalogApi } from '../../shared/supplier-catalog';
import type { PurchasingApi } from '../../shared/supplier-order';
import type { PricingApi } from '../../shared/pricing';
import { actionOf, comboLabel, DEFAULT_KEYMAP, type KeyAction, type Keymap, type ToolsApi } from '../../shared/register-tools';
import type { ProductAdminApi, ProductDetail } from '../../shared/product-admin';
import type { PrepareConversionResult } from '../../shared/quotes';
import type { TableCharge } from '../../shared/dining';
import { businessToday, type SalePrescription } from '../../shared/prescription';
import type { UserSummary } from '../../shared/auth';
import type { ClubApi } from '../../shared/club';
import type { CustomerSummary, CustomersApi } from '../../shared/customers';
import { CustomersDialog } from '../customers/CustomersDialog';
import type { AccountsApi, Layaway, LayawaysApi } from '../../shared/accounts';
import { NewLayawayDialog } from '../layaways/NewLayawayDialog';
import { CheckoutDialog } from '../checkout/CheckoutDialog';
import { NewProductDialog } from '../products/NewProductDialog';
import { ProductPanelDialog } from '../products/ProductPanelDialog';
import { newProductFormFor, type ProductFormValues } from '../products/product-form';
import { describeReprint, REPRINT_FAILED } from '../checkout/reprint-message';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { LinePriceDialog } from './LinePriceDialog';
import { MiscItemDialog, type MiscItem } from './MiscItemDialog';
import { QuantityDialog } from './QuantityDialog';
import { ModifierPicker } from './ModifierPicker';
import { PackagingPicker } from './PackagingPicker';
import { isFractionalPackaging, packagingUnitPriceE4, priceEachE4, type ProductPackaging } from '../../shared/packaging';
import { needsMeasuring } from './quantity-entry';
import { formatMultiplier, multipliedQuantity, MULTIPLIER_KEY, readMultiplier } from './quantity-multiplier';
import { formatQuantity } from './format';
import { SaleLines } from './SaleLines';
import { LotPickerDialog, lotExpiryText } from './LotPickerDialog';
import { SaleControlsDialog, type SerialLineNeed } from './SaleControlsDialog';
import { allocateFefo, type LotBalance, type TraceabilityApi } from '../../shared/traceability';
import { EMPTY_SALE, lineKeyOf, saleReducer, type SaleLine, type SaleState } from './sale-state';
import { SaleSummary } from './SaleSummary';
import { CouponField } from './CouponField';
import { promoteSale } from './sale-promotions';
import { savingsOf, type PromotionRuleRecord } from '../../shared/promotions';
import { ScanDetector } from './scan-detector';
import { SearchResults, resultOptionId, SEARCH_RESULTS_ID } from './SearchResults';
import { useProductSearch } from './use-product-search';

const CATALOG_FAILURE = 'No se pudo consultar el catálogo. Intenta de nuevo y, si sigue fallando, reinicia la caja.';

const EMPTY_SALE_MESSAGE = 'Agrega al menos un producto para cobrar.';
const COUPON_UNAVAILABLE = 'El cupón ya no está apartado para esta venta. Vuelve a aplicarlo o cobra sin cupón.';
const CATALOG_CHANGED =
  'El catálogo cambió mientras armabas la venta, y un precio o un producto ya no es el que ves. No se cobró nada. Quita los productos y vuelve a agregarlos para ver los precios nuevos.';
const CASH_CLOSED = 'La caja está cerrada. Ábrela con su fondo para poder cobrar.';
const CASH_NOT_OPENED = 'No se puede cobrar: la caja no está abierta (solo administrar). Ábrela con su fondo de caja (F3) para cobrar.';
const NO_LINE_FOR_QUANTITY = 'Elige primero un producto de la venta: agrégalo o muévete a él con las flechas, y cambia su cantidad.';
const PACKAGE_PRICE = 'El precio de un paquete se cambia en el panel del producto (F10), en «Presentaciones».';
const WHOLE_PACKAGES = 'Los paquetes van enteros: escribe cuántos paquetes, por ejemplo 2*.';
const NO_LINE_FOR_PRICE = 'Elige primero un producto de la venta: agrégalo o muévete a él con las flechas, y cambia su precio para esta venta.';
const MISC_PRICE = 'El artículo varios ya lleva el precio que escribiste. Quítalo y agrégalo otra vez para cambiarlo.';
const SAVE_FAILURE = 'No se pudo guardar la venta. No se cobró nada. Intenta de nuevo y, si sigue fallando, reinicia la caja.';

function describeMiscRefusal(result: Extract<SavePendingSaleResult, { status: 'authorization_required' | 'wrong_pin' | 'locked' }>): string {
  switch (result.status) {
    case 'authorization_required':
      return 'El artículo varios lo aprueba el dueño. Quítalo y agrégalo otra vez con su PIN. No se cobró nada.';
    case 'wrong_pin':
      return `PIN del dueño incorrecto. Quedan ${result.attemptsLeft} intentos. Quita el artículo varios y agrégalo otra vez. No se cobró nada.`;
    case 'locked':
      return 'Demasiados intentos con el PIN del dueño. Espera unos minutos. No se cobró nada.';
  }
}

function notFoundMessage(text: string): string {
  return `No encontramos «${text}». Revisa el código o busca el producto por nombre.`;
}

function isPrintableKey(event: KeyboardEvent): boolean {
  return event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey;
}

interface SaleScreenProps {
  readonly posApi: PosApi;
  /** The prices of the catalog. Without it, F7 does nothing and the sale is saved with the catalog prices only. */
  readonly pricingApi?: PricingApi;
  /** Adding products that are not in the catalog (E1-42). Without it, F5 does nothing and a missing product only says so. */
  readonly productApi?: ProductAdminApi;
  /** While true, another part of the screen has the keyboard, and the lookup box waits. */
  readonly isKeyboardElsewhere: boolean;
  /** Whether the owner is signed in. A cashier who sells a miscellaneous item needs the PIN of the owner. */
  readonly isOwner?: boolean;
  readonly onOpenAppearance: () => void;
  /** Called when the cashier asks to sign out. */
  readonly onSignOut: () => void;
  /** Called when the cashier asks for the cash of the register, or needs to open it. */
  readonly onOpenCash: () => void;
  /** Called when the cashier asks to take back a sale. */
  readonly onOpenReturns: () => void;
  /** Called when the owner asks for the administration: the catalog of Eleventa and the backups. */
  readonly onOpenAdmin: () => void;
  /** Called when the person asks for the summary of the business (E1-45). Without it, F11 does nothing. */
  readonly onOpenDashboard?: () => void;
  /** Opens the orders to suppliers (E1-44) with Shift+F11. Without it, Shift+F11 does nothing. */
  readonly onOpenSupplierOrder?: () => void;
  /** Opens the fast receiving panel (E1-77). */
  readonly onOpenReceiving?: () => void;
  /** The suppliers and their orders, for «Pedir más» in the product panel (E1-50). */
  readonly purchasingApi?: PurchasingApi;
  /** The price lists of the suppliers: a new product whose code is in one is offered the link (E1-66). */
  readonly catalogApi?: Pick<SupplierCatalogApi, 'findCodeMatches'>;
  /** Called after a sale was collected, so the cash of the register is read again. */
  readonly onCashChanged: () => void;
  /** False while nobody opened the cash, as in «Solo administrar»: the sale is rung up, but it cannot be charged (E1-54). */
  readonly isCashOpen?: boolean;
  /** The keys of each action. Without it, the register answers to the keys it was born with. */
  readonly keymap?: Keymap;
  /** Bridge for the tools of the register. Without it, a dropped sale leaves no entry in the audit log. */
  readonly toolsApi?: ToolsApi;
  /** Opens the settings of the register. Without it, its key does nothing. */
  readonly onOpenSettings?: () => void;
  /** Opens the list of sales, where a past sale is cancelled. Without it, its key does nothing. */
  readonly onOpenSalesHistory?: () => void;
  /** Opens the log of missing items with what was looked for. Without it, its key does nothing. */
  readonly onOpenMissingItems?: (text: string) => void;
  /** Opens the products without cost and their walk-through (E1-76). Without it, its key does nothing. */
  readonly onOpenMissingCosts?: () => void;
  /** Opens the panel of the quotes (F2-07). Without it, its key does nothing. */
  readonly onOpenQuotes?: () => void;
  /** Opens the panel of the repair orders (F2-17). Without it, its key does nothing. */
  readonly onOpenRepairs?: () => void;
  /** Opens «Traspasos» between branches (F4-06). Without it, its key does nothing. */
  readonly onOpenTransfers?: () => void;
  /** Opens the tables of a restaurant (F4-19). Without it, its key does nothing. */
  readonly onOpenTables?: () => void;
  /** Opens the list of customers (E1-67). Without it, its key does nothing. */
  readonly onOpenCustomers?: () => void;
  /** Opens the layaways (E1-67). Without it, its key does nothing. */
  readonly onOpenLayaways?: () => void;
  /** Opens what customers owe, only for the owner (E1-67). Without it, its key does nothing. */
  readonly onOpenReceivables?: () => void;
  /** Opens the tradesmen club (F2-06). */
  readonly onOpenClub?: () => void;
  /** A quote the person chose to sell, to ring up in place of an empty sale. */
  readonly incomingQuote?: Extract<PrepareConversionResult, { status: 'ready' }> | null;
  /** Called once the incoming quote was rung up or refused, so it is not taken twice. */
  readonly onIncomingQuoteTaken?: () => void;
  /** Called after the sale of a quote was collected, to mark the quote as sold with its sale. */
  readonly onQuoteSold?: (quoteId: string, saleId: string) => void;
  /** Part of the check of a table the waiter chose to charge, to ring up in place of an empty sale (F4-19). */
  readonly incomingTable?: TableCharge | null;
  /** Called once the incoming check was rung up or refused, so it is not taken twice. */
  readonly onIncomingTableTaken?: () => void;
  /** Called after the sale of a check was collected; the register already marked its lines charged. */
  readonly onTableSold?: (orderId: string) => void;
  /** The customers, so the cashier can attach one to the sale (F2-04). */
  readonly customersApi?: CustomersApi;
  /** Who is signed in; the customers dialog needs it. */
  readonly user?: UserSummary;
  /** The customer accounts, so the customers dialog shows the credit (F2-09). */
  readonly accountsApi?: AccountsApi;
  /** The layaways, so a sale with a customer can be set aside instead of collected (F2-08). */
  readonly layawaysApi?: LayawaysApi;
  /** The club, so a member buys at the price of his list and pays with points (F2-06). */
  readonly clubApi?: ClubApi;
  /** The lots and serials of controlled products (F4-16, F4-17). Without it, the main process picks lots and asks for serials. */
  readonly traceabilityApi?: Pick<TraceabilityApi, 'lotsOf' | 'checkSerial' | 'controlsOf' | 'setControls' | 'registerStock'>;
}

/** The serials or the lot chosen for a line of the sale (ADR 0148). */
interface LineTraceChoice {
  readonly serialNumbers?: readonly string[];
  readonly lotId?: string;
}

/** Today in the time zone of the register, as `YYYY-MM-DD`, to tell expired lots apart. */
function localToday(): string {
  const now = new Date();
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** How many serials a line needs: one per piece. */
function serialCountOf(quantityMilli: number): number {
  return Math.floor(quantityMilli / 1000);
}

const SALE_NOT_EMPTY_FOR_QUOTE = 'La venta en curso ya tiene productos. Cóbrala o cancélala y vuelve a convertir la cotización.';

/** What the cashier is told when a quote lands on the sale. */
function describeLoadedQuote(quote: Extract<PrepareConversionResult, { status: 'ready' }>): string {
  const parts = [`Venta de la cotización ${quote.folio}.`];
  if (quote.isExpired) {
    parts.push('La cotización venció: se cobra con los precios de hoy.');
  } else {
    const changed = quote.lines.filter((line) => line.chargedPriceE4 !== line.product.unitPriceE4).length;
    if (changed > 0) {
      parts.push(`${changed === 1 ? 'Un precio de hoy es distinto' : `${String(changed)} precios de hoy son distintos`}: se respeta el precio cotizado.`);
    }
  }
  if (quote.skipped.length > 0) {
    parts.push(`Ya no se vende${quote.skipped.length === 1 ? '' : 'n'}: ${quote.skipped.join(', ')}.`);
  }
  return parts.join(' ');
}

/**
 * The sale being rung up. The lookup box keeps the keyboard at all times, so a scan always lands there. It is not a
 * controlled input: a scan is a burst of keys, and redrawing the screen on each one would only slow it down.
 *
 * @param props.posApi bridge to the main process
 * @param props.pricingApi bridge for changing the price of a product, when the register offers it
 * @param props.productApi bridge for adding a product that is not in the catalog, when the register offers it
 * @param props.isKeyboardElsewhere whether a dialog is using the keyboard
 * @param props.onOpenAppearance called when the cashier asks for the appearance dialog
 * @param props.onSignOut called when the cashier asks to sign out
 * @param props.onOpenCash called when the cashier asks for the cash of the register
 * @param props.onOpenReturns called when the cashier asks to take back a sale
 * @param props.onOpenAdmin called when the owner asks for the administration
 * @param props.onOpenDashboard called when the person asks for the summary of the business
 * @param props.onOpenSupplierOrder called when the person asks for the orders to suppliers (Shift+F11)
 * @param props.onOpenReceiving called when the person asks to receive goods (Shift+F10)
 * @param props.onOpenCustomers called when the person asks for the customers
 * @param props.onOpenLayaways called when the person asks for the layaways
 * @param props.onOpenReceivables called when the owner asks for what customers owe
 * @param props.onOpenClub called when the person asks for the tradesmen club
 * @param props.onCashChanged called after a sale was collected
 * @param props.isCashOpen false while the cash is not open, so a sale cannot be charged
 * @returns the screen
 */
export function SaleScreen({ posApi, pricingApi, productApi, isKeyboardElsewhere, isOwner = false, onOpenAppearance, onSignOut, onOpenCash, onOpenReturns, onOpenAdmin, onOpenDashboard, onOpenSupplierOrder, onOpenReceiving, onCashChanged, isCashOpen = true, keymap = DEFAULT_KEYMAP, toolsApi, onOpenSettings, onOpenSalesHistory, onOpenMissingItems, onOpenMissingCosts, onOpenQuotes, onOpenRepairs, onOpenTransfers, onOpenTables, onOpenCustomers, onOpenLayaways, onOpenReceivables, onOpenClub, incomingQuote = null, onIncomingQuoteTaken, onQuoteSold, incomingTable = null, onIncomingTableTaken, onTableSold, purchasingApi, catalogApi, customersApi, user, accountsApi, layawaysApi, clubApi, traceabilityApi }: SaleScreenProps): ReactElement {
  const [sale, dispatch] = useReducer(saleReducer, EMPTY_SALE);
  // The promotions of the register (F3-14, ADR 0144): read again whenever a sale starts, so a rule that arrived from the
  // core applies from the next sale on. The main process applies the same rules when the sale is saved.
  const [promotionRules, setPromotionRules] = useState<readonly PromotionRuleRecord[]>([]);
  const loadPromotionRules = useCallback((): void => {
    posApi
      .listPromotionRules?.()
      .then(setPromotionRules)
      .catch(() => setPromotionRules([]));
  }, [posApi]);
  const isSaleEmpty = sale.lines.length === 0;
  useEffect(() => {
    if (isSaleEmpty) {
      loadPromotionRules();
      // A new sale asks again for the age of its buyer and starts without lots, serials or coupon. The coupon is not
      // given back: a completed sale used it, and the core frees one that no sale used when its claim expires.
      setCoupon(null);
      isAgeConfirmed.current = false;
      prescriptionRef.current = null;
      traceChoicesRef.current = {};
      setTraceChoices({});
    }
  }, [isSaleEmpty, loadPromotionRules]);
  // The lots of the products followed by lot, so each line shows the one it will be taken from (FEFO).
  const lotProductIds = [...new Set(sale.lines.filter((line) => line.product.tracking === 'lot').map((line) => line.product.id))].join(',');
  useEffect(() => {
    if (traceabilityApi === undefined || lotProductIds === '') {
      return;
    }
    let isCurrent = true;
    Promise.all(lotProductIds.split(',').map(async (productId) => [productId, await traceabilityApi.lotsOf(productId)] as const))
      .then((entries) => {
        if (isCurrent) {
          setLotsByProduct(Object.fromEntries(entries));
        }
      })
      .catch(() => undefined);
    return () => {
      isCurrent = false;
    };
  }, [lotProductIds, traceabilityApi]);
  // The coupon of the sale (F3-15, ADR 0153) adds its rule, or unlocks one the register keeps, on top of the rest.
  const [coupon, setCoupon] = useState<HeldCoupon | null>(null);
  const promoted = useMemo(
    () =>
      promoteSale(
        sale.lines,
        coupon === null ? promotionRules : [...promotionRules, ...coupon.rules],
        new Date().toISOString(),
        (error) => console.warn('Promotions could not be applied; the sale goes at its prices', error),
        coupon?.unlockedRuleIds ?? [],
      ),
    [sale.lines, promotionRules, coupon],
  );
  const savedCents = promoted.lines.reduce((total, line) => total + savingsOf(line.promotion), 0);
  const [notice, setNotice] = useState<string | null>(null);
  const [detector] = useState(() => new ScanDetector());
  const [savedSale, setSavedSale] = useState<PendingSale | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [measuring, setMeasuring] = useState<CatalogProduct | null>(null);
  /** What the quantity dialog of a measured product starts with: the multiplier, when it needs confirmation. */
  const [measuringText, setMeasuringText] = useState('');
  /** The quantity typed before `*`, waiting for the next product (E1-72). Null while there is none. */
  const [multiplierMilli, setMultiplierMilli] = useState<number | null>(null);
  /** The same multiplier, read when a product arrives after an await, so it is never the one of an older render. */
  const multiplier = useRef<number | null>(null);
  /** A product with packagings waiting for the cashier to say how it is sold (E1-71), with its multiplier. */
  const [choosingPackaging, setChoosingPackaging] = useState<{
    readonly product: CatalogProduct & { readonly packagings: readonly ProductPackaging[] };
    readonly multiplierMilli: number | null;
    /** Set when a code shared by several presentations was scanned: only those are offered (E1-85). */
    readonly sharedCode?: { readonly includesBase: boolean };
  } | null>(null);
  /** A product with options waiting for the cashier to choose them (F4-14), with how many of it. */
  const [choosingModifiers, setChoosingModifiers] = useState<{
    readonly product: CatalogProduct & { readonly modifierGroups: readonly ModifierGroup[] };
    readonly quantityMilli: number | undefined;
  } | null>(null);
  /** A piece of a product stocked by the kilo, waiting for the cashier to say how many (E1-75). */
  const [countingPieces, setCountingPieces] = useState<{ readonly product: CatalogProduct; readonly packaging: ProductPackaging } | null>(null);
  /** Whether the quantity of the selected line is being changed (E1-72). */
  const [isChangingQuantity, setIsChangingQuantity] = useState(false);
  const [isAddingMisc, setIsAddingMisc] = useState(false);
  /** The customer the sale is for, if the cashier attached one (F2-04). */
  const [customer, setCustomer] = useState<CustomerSummary | null>(null);
  const [isPickingCustomer, setIsPickingCustomer] = useState(false);
  const [isSettingAside, setIsSettingAside] = useState(false);
  /** Whether the price of the selected line is being changed for this sale. */
  const [isPricingLine, setIsPricingLine] = useState(false);
  /** Whether the cashier is being asked before the sale is dropped. */
  const [isCancelling, setIsCancelling] = useState(false);
  /** What was looked for and not found, so the cashier can add it as a new product (E1-42). */
  const [missing, setMissing] = useState<{ readonly text: string; readonly fromScanner: boolean } | null>(null);
  /** The panel of a product (E1-43), with the product it starts from. Null while it is closed. */
  const [productPanel, setProductPanel] = useState<{ readonly product: CatalogProduct | null } | null>(null);
  /** The form of a new product, with what is loaded in it. Null while it is closed. */
  const [newProduct, setNewProduct] = useState<{ readonly initial: ProductFormValues; readonly lookedFor: string | null } | null>(null);
  /** The quote this sale comes from (F2-07), until it is collected or dropped. */
  const [fromQuote, setFromQuote] = useState<{ readonly id: string; readonly folio: string } | null>(null);
  // The check of the table this sale charges, which the main process checks again before saving it (F4-19, ADR 0157).
  const [fromTable, setFromTable] = useState<{ readonly orderId: string; readonly tableName: string; readonly lineIds: readonly string[] } | null>(null);
  /** The serials or lot chosen for each line, by its key. A ref as well, so a checkout right after a choice reads it. */
  const [traceChoices, setTraceChoices] = useState<Readonly<Record<string, LineTraceChoice>>>({});
  const traceChoicesRef = useRef<Readonly<Record<string, LineTraceChoice>>>({});
  const updateTraceChoices = (next: Readonly<Record<string, LineTraceChoice>>): void => {
    traceChoicesRef.current = next;
    setTraceChoices(next);
  };
  /** Whether the cashier confirmed the age of the buyer in this sale (F4-20): asked once per sale. */
  const isAgeConfirmed = useRef(false);
  /** What the sale needs before it is charged, while the dialog asks for it. */
  const [controls, setControls] = useState<{
    readonly needsAge: boolean;
    readonly serialLines: readonly SerialLineNeed[];
    readonly prescription: { readonly retained: boolean } | null;
  } | null>(null);
  // The prescription captured for this sale, once, for every product of it that asks for one (F4-21, ADR 0157).
  const prescriptionRef = useRef<SalePrescription | null>(null);
  /** The line whose lot is being chosen (F4-16). */
  const [pickingLot, setPickingLot] = useState<{ readonly lineKey: string; readonly product: CatalogProduct } | null>(null);
  const [lotsByProduct, setLotsByProduct] = useState<Readonly<Record<string, readonly LotBalance[]>>>({});
  const isSaving = useRef(false);
  /** The PIN the owner typed for the miscellaneous items of this sale. It lives only until the sale is saved or cleared. */
  const ownerPin = useRef<string | undefined>(undefined);
  const inputRef = useRef<HTMLInputElement>(null);

  const showCatalogFailure = useCallback(() => setNotice(CATALOG_FAILURE), []);
  /** The products already priced for the customer of the sale, so each one is asked once (F2-06). */
  const pricedForCustomer = useRef(new Set<string>());

  // A member buys at the price of his list: attaching him prices every line again, and taking him off puts them back at
  // the public price. The main process prices the sale again when it is saved, so this only shows it (ADR 0101).
  useEffect(() => {
    pricedForCustomer.current = new Set();
    if (customer === null || clubApi === undefined) {
      dispatch({ type: 'set-list-prices', listPrices: null });
      return;
    }
    let isCurrent = true;
    const productIds = sale.lines.map((line) => line.product.id).filter((id) => !isMiscLineId(id));
    clubApi
      .pricesFor(customer.id, productIds)
      .then((result) => {
        if (!isCurrent) {
          return;
        }
        productIds.forEach((id) => pricedForCustomer.current.add(id));
        dispatch({ type: 'set-list-prices', listPrices: result === null ? null : { name: result.priceListName, prices: result.prices } });
        if (result !== null) {
          setInfo(`${customer.name} compra con la lista «${result.priceListName}».`);
        }
      })
      .catch(() => undefined);
    return () => {
      isCurrent = false;
    };
    // Only a new customer prices the sale again; new lines are priced as they are added.
  }, [customer, clubApi]);

  useEffect(() => {
    if (incomingQuote === null) {
      return;
    }
    onIncomingQuoteTaken?.();
    if (sale.lines.length > 0 || savedSale !== null) {
      setNotice(SALE_NOT_EMPTY_FOR_QUOTE);
      return;
    }
    dispatch({ type: 'load-quote', lines: incomingQuote.lines });
    setFromQuote({ id: incomingQuote.quoteId, folio: incomingQuote.folio });
    setNotice(null);
    setInfo(describeLoadedQuote(incomingQuote));
    // Only a new quote is taken; the sale it lands on is read as it was at that moment.
  }, [incomingQuote]);

  // A sale emptied by hand is no longer the sale of its quote.
  useEffect(() => {
    if (sale.lines.length === 0 && fromQuote !== null) {
      setFromQuote(null);
    }
  }, [sale.lines.length, fromQuote]);

  useEffect(() => {
    if (incomingTable === null) {
      return;
    }
    onIncomingTableTaken?.();
    if (sale.lines.length > 0 || savedSale !== null) {
      setNotice('Termina o cancela la venta en pantalla antes de cobrar una mesa.');
      return;
    }
    dispatch({ type: 'load-table', lines: incomingTable.lines });
    setFromTable({ orderId: incomingTable.orderId, tableName: incomingTable.tableName, lineIds: incomingTable.lineIds });
    setNotice(null);
    setInfo(`Cobrando la mesa ${incomingTable.tableName}. Cambiar los productos cancela el cobro de la mesa.`);
    // Only a new check is taken; the sale it lands on is read as it was at that moment.
  }, [incomingTable]);

  // A sale emptied by hand is no longer the sale of its table.
  useEffect(() => {
    if (sale.lines.length === 0 && fromTable !== null) {
      setFromTable(null);
    }
  }, [sale.lines.length, fromTable]);
  const search = useProductSearch(posApi, showCatalogFailure);

  // The keys of the sale (F4, F10…) are read in the lookup box. A layout effect gives it the focus in the same step the
  // last dialog closes: a passive effect runs after the paint, and a key pressed in between would land nowhere and be lost.
  useLayoutEffect(() => {
    if (!isKeyboardElsewhere && savedSale === null && measuring === null && !isAddingMisc && !isPricingLine && !isChangingQuantity && choosingPackaging === null && choosingModifiers === null && countingPieces === null && !isCancelling && newProduct === null && productPanel === null && !isPickingCustomer && !isSettingAside && controls === null && pickingLot === null) {
      inputRef.current?.focus();
    }
  }, [isKeyboardElsewhere, savedSale, measuring, isAddingMisc, isPricingLine, isChangingQuantity, choosingPackaging, choosingModifiers, countingPieces, isCancelling, newProduct, productPanel, isPickingCustomer, isSettingAside, controls, pickingLot]);

  const setMultiplier = (milli: number | null): void => {
    multiplier.current = milli;
    setMultiplierMilli(milli);
  };

  const addMiscItem = ({ name, unitPriceE4, quantityMilli, ownerPin: pin }: MiscItem): void => {
    const product: CatalogProduct = {
      id: `${MISC_LINE_ID_PREFIX}${crypto.randomUUID()}`,
      name,
      unit: 'piece',
      unitPriceE4,
      taxRate: { factor: 'rate', rateBp: MISC_TAX_RATE_BP },
    };
    dispatch({ type: 'add-product', product, quantityMilli });
    if (pin !== undefined) {
      ownerPin.current = pin;
    }
    setIsAddingMisc(false);
    setNotice(null);
  };

  const confirmQuantity = (quantityMilli: number): void => {
    if (measuring !== null) {
      dispatch({ type: 'add-product', product: measuring, quantityMilli });
    }
    setMeasuring(null);
    setMeasuringText('');
  };

  // The quantity of the selected line, typed instead of pressing + many times (E1-72).
  const openLineQuantity = (): void => {
    if (isSaving.current) {
      return;
    }
    if (sale.lines.some((line) => lineKeyOf(line) === sale.selectedLineKey)) {
      setIsChangingQuantity(true);
    } else {
      setNotice(NO_LINE_FOR_QUANTITY);
    }
  };

  const finishLineQuantity = (quantityMilli: number): void => {
    setIsChangingQuantity(false);
    dispatch({ type: 'set-quantity', quantityMilli });
    setNotice(null);
  };

  // The sale is saved before the payment screen opens, so a power cut while charging leaves it to recover (ADR 0010).
  const startCheckout = async (): Promise<void> => {
    if (sale.lines.length === 0) {
      setNotice(EMPTY_SALE_MESSAGE);
      return;
    }
    if (isSaving.current || isKeyboardElsewhere || measuring !== null || isAddingMisc || isPricingLine || isChangingQuantity || choosingPackaging !== null || choosingModifiers !== null || countingPieces !== null || isCancelling || newProduct !== null || productPanel !== null || isPickingCustomer || isSettingAside) {
      return;
    }
    if (!isCashOpen) {
      setNotice(CASH_NOT_OPENED);
      onOpenCash();
      return;
    }
    if (controls !== null || pickingLot !== null) {
      return;
    }
    // A product for adults or sold by serial asks once, together, before the payment screen (ADR 0148).
    const needsAge = !isAgeConfirmed.current && sale.lines.some((line) => line.product.ageRestricted === true);
    const serialLines: SerialLineNeed[] =
      traceabilityApi === undefined
        ? []
        : sale.lines
            .filter((line) => line.product.tracking === 'serial' && (traceChoicesRef.current[lineKeyOf(line)]?.serialNumbers?.length ?? 0) !== serialCountOf(line.quantity.milli))
            .map((line) => ({
              lineKey: lineKeyOf(line),
              productId: line.product.id,
              productName: line.product.name,
              count: serialCountOf(line.quantity.milli),
              serials: traceChoicesRef.current[lineKeyOf(line)]?.serialNumbers ?? [],
            }));
    const prescribed = sale.lines.filter((line) => line.product.prescription !== undefined);
    const prescription = prescriptionRef.current === null && prescribed.length > 0 ? { retained: prescribed.some((line) => line.product.prescription === 'retained') } : null;
    if (needsAge || serialLines.length > 0 || prescription !== null) {
      setControls({ needsAge, serialLines, prescription });
      return;
    }
    isSaving.current = true;
    try {
      const hasMisc = sale.lines.some((line) => isMiscLineId(line.product.id));
      const idempotencyKey = crypto.randomUUID();
      const saveSale = (withSeenPrices: boolean): Promise<SavePendingSaleResult> =>
        posApi.savePendingSale({
          idempotencyKey,
          lines: sale.lines.map(({ product, quantity, catalogPriceE4, packaging, modifiers }) => {
            const choice = traceChoicesRef.current[lineKeyOf({ product, packaging, modifiers })];
            const trace = {
              ...(choice?.serialNumbers === undefined || choice.serialNumbers.length === 0 ? {} : { serialNumbers: choice.serialNumbers.slice(0, serialCountOf(quantity.milli)) }),
              ...(choice?.lotId === undefined ? {} : { lotId: choice.lotId }),
              // The main process prices the options again, so the screen sends only which ones (ADR 0152).
              ...(modifiers === undefined ? {} : { modifierOptionIds: modifiers.map((modifier) => modifier.optionId) }),
            };
            return isMiscLineId(product.id)
              ? { miscellaneous: { name: product.name, unitPriceE4: product.unitPriceE4 }, quantityMilli: quantity.milli }
              : catalogPriceE4 !== undefined
                ? { productId: product.id, quantityMilli: quantity.milli, saleUnitPriceE4: product.unitPriceE4, ...trace }
                : {
                    productId: product.id,
                    quantityMilli: quantity.milli,
                    ...(withSeenPrices ? { unitPriceE4: product.unitPriceE4 } : {}),
                    ...(packaging === undefined ? {} : { packagingId: packaging.id }),
                    ...trace,
                  };
          }),
          ...(isAgeConfirmed.current ? { ageConfirmed: true } : {}),
          expectedTotalCents: promoted.totals.totalCents,
          ...(hasMisc && ownerPin.current !== undefined ? { ownerPin: ownerPin.current } : {}),
          ...(customer === null ? {} : { customerId: customer.id }),
          ...(coupon === null ? {} : { couponRedemptionId: coupon.redemptionId }),
          ...(prescriptionRef.current === null ? {} : { prescription: prescriptionRef.current }),
          ...(fromTable === null ? {} : { tableCheck: { orderId: fromTable.orderId, lineIds: fromTable.lineIds } }),
        });
      let result = await saveSale(false);
      // The owner may have changed a price while this sale was being rung up. The lines keep the price they show, so the
      // sale is offered again with those prices, and the main process honors them only if they are the price just replaced
      // (ADR 0047). Nothing was saved the first time.
      if (result.status === 'catalog_changed' && pricingApi !== undefined) {
        result = await saveSale(true);
      }
      if (result.status === 'saved') {
        setSavedSale(result.sale);
      } else if (result.status === 'no_cash_session') {
        setNotice(CASH_CLOSED);
        onOpenCash();
      } else if (result.status === 'authorization_required' || result.status === 'wrong_pin' || result.status === 'locked') {
        ownerPin.current = undefined;
        setNotice(describeMiscRefusal(result));
      } else if (result.status === 'age_confirmation_required') {
        isAgeConfirmed.current = false;
        setNotice(`Confirma la edad del comprador antes de cobrar.`);
      } else if (result.status === 'serial_required') {
        setNotice(`Escanea el número de serie de ${result.productName} antes de cobrar.`);
      } else if (result.status === 'serial_unavailable') {
        updateTraceChoices(
          Object.fromEntries(
            Object.entries(traceChoicesRef.current).map(([key, choice]) => [key, { ...choice, serialNumbers: (choice.serialNumbers ?? []).filter((serial) => serial !== result.serialNumber) }]),
          ),
        );
        setNotice(`La serie ${result.serialNumber} ya no está disponible. Escanea otra y cobra de nuevo.`);
      } else if (result.status === 'lot_not_found') {
        updateTraceChoices(Object.fromEntries(Object.entries(traceChoicesRef.current).map(([key, { lotId: _lotId, ...choice }]) => [key, choice])));
        setNotice('Ese lote ya no está en la caja: la venta toma el primero en caducar. Cobra de nuevo.');
      } else if (result.status === 'prescription_required') {
        prescriptionRef.current = null;
        setNotice('Captura la receta médica antes de cobrar.');
      } else if (result.status === 'prescription_invalid') {
        prescriptionRef.current = null;
        setNotice(result.message);
      } else if (result.status === 'table_check_changed') {
        setFromTable(null);
        dispatch({ type: 'clear' });
        setNotice('La cuenta de la mesa cambió mientras cobrabas. Ábrela otra vez desde Mesas.');
      } else if (result.status === 'coupon_unavailable') {
        setCoupon(null);
        setNotice(COUPON_UNAVAILABLE);
      } else {
        // A price or a promotion changed while the sale was rung up: the screen reads the rules again before the retry.
        loadPromotionRules();
        setNotice(CATALOG_CHANGED);
      }
    } catch {
      setNotice(SAVE_FAILURE);
    } finally {
      isSaving.current = false;
    }
  };

  // The price of the selected line, for this sale only. The catalog keeps its price (ADR 0061).
  const openLinePrice = (): void => {
    if (isSaving.current) {
      return;
    }
    const selectedLine = sale.lines.find((line) => lineKeyOf(line) === sale.selectedLineKey);
    if (selectedLine === undefined) {
      setNotice(NO_LINE_FOR_PRICE);
    } else if (isMiscLineId(selectedLine.product.id)) {
      setNotice(MISC_PRICE);
    } else if (selectedLine.packaging !== undefined) {
      setNotice(PACKAGE_PRICE);
    } else {
      setIsPricingLine(true);
    }
  };

  const finishLinePrice = (unitPriceE4: number): void => {
    const line = sale.lines.find((candidate) => lineKeyOf(candidate) === sale.selectedLineKey);
    setIsPricingLine(false);
    if (line === undefined) {
      return;
    }
    const catalogPriceE4 = line.catalogPriceE4 ?? line.product.unitPriceE4;
    dispatch({ type: 'set-line-price', unitPriceE4 });
    setNotice(null);
    setInfo(
      unitPriceE4 === catalogPriceE4
        ? `${line.product.name} vuelve a su precio del catálogo: ${formatUnitPriceE4(catalogPriceE4)}.`
        : `${line.product.name} se cobra a ${formatUnitPriceE4(unitPriceE4)} solo en esta venta. El catálogo sigue en ${formatUnitPriceE4(catalogPriceE4)}.`,
    );
  };

  // The checkout goes on once the dialog of the controls is closed and the screen drew its choices.
  const [resumeCheckout, setResumeCheckout] = useState(0);
  useEffect(() => {
    if (resumeCheckout > 0) {
      void startCheckout();
    }
  }, [resumeCheckout]);

  /** The lot a line of a product followed by lot is taken from, and a way to choose another (F4-16). */
  const lotNoteOf = (line: SaleLine): ReactElement | null => {
    if (line.product.tracking !== 'lot' || traceabilityApi === undefined) {
      return null;
    }
    const lots = lotsByProduct[line.product.id] ?? [];
    if (lots.length === 0) {
      return null;
    }
    const lineKey = lineKeyOf(line);
    const today = localToday();
    const first = allocateFefo(lots, line.quantity.milli, today, traceChoices[lineKey]?.lotId ?? null)[0];
    return (
      <button
        type="button"
        className="button-link line-lot"
        tabIndex={-1}
        onClick={(event) => {
          event.stopPropagation();
          setPickingLot({ lineKey, product: line.product });
        }}
      >
        {first === undefined ? 'Sin lote vigente' : `Lote ${first.code} · ${lotExpiryText(first, today)}`} · cambiar
      </button>
    );
  };

  const askToCancelSale = (): void => {
    if (sale.lines.length > 0 && !isSaving.current) {
      setIsCancelling(true);
    }
  };

  const cancelSale = (): void => {
    // The entry is best effort: a sale that was never saved must be dropped even if the log cannot be written.
    toolsApi?.recordSaleCancelled({ lineCount: sale.lines.length, totalCents: promoted.totals.totalCents }).catch(() => undefined);
    setIsCancelling(false);
    ownerPin.current = undefined;
    setFromQuote(null);
    setFromTable(null);
    setCustomer(null);
    setMultiplier(null);
    dispatch({ type: 'clear' });
    clearLookup();
    setNotice(null);
    setMissing(null);
    setInfo('Venta cancelada. No se cobró nada.');
  };

  // The product to start from is the one the cashier is pointing at, as with the price.
  const openProductPanel = (): void => {
    if (productApi === undefined || isSaving.current) {
      return;
    }
    const highlighted = search.results[search.highlightedIndex];
    const selectedLine = sale.lines.find((line) => lineKeyOf(line) === sale.selectedLineKey);
    setProductPanel({ product: highlighted ?? (selectedLine !== undefined && !isMiscLineId(selectedLine.product.id) ? selectedLine.product : null) });
  };

  const openNewProduct = (): void => {
    if (productApi === undefined || isSaving.current) {
      return;
    }
    setNewProduct({ initial: newProductFormFor(missing?.text ?? '', missing?.fromScanner ?? false), lookedFor: missing?.text ?? null });
  };

  const finishNewProduct = (product: ProductDetail): void => {
    const lookedFor = newProduct?.lookedFor ?? null;
    setNewProduct(null);
    setMissing(null);
    setNotice(null);
    clearLookup();
    if (lookedFor !== null && product.isActive) {
      // The product the customer brought is the one being rung up, so it goes straight onto the sale.
      addProduct({ id: product.id, name: product.name, unit: product.unit, unitPriceE4: product.unitPriceE4, taxRate: product.taxRate }, lookedFor);
      setInfo(`Producto nuevo: ${product.name}. Ya está en la venta y en el catálogo.`);
    } else {
      setInfo(`Producto nuevo: ${product.name}. Quedó guardado con tu nombre.`);
    }
  };

  const reprintLast = async (): Promise<void> => {
    try {
      setInfo(describeReprint(await posApi.reprintLastTicket()));
    } catch {
      setInfo(REPRINT_FAILED);
    }
  };

  const finishCheckout = (wasCollected: boolean): void => {
    const collectedId = savedSale?.id;
    setSavedSale(null);
    if (wasCollected) {
      if (fromQuote !== null && collectedId !== undefined) {
        onQuoteSold?.(fromQuote.id, collectedId);
      }
      if (fromTable !== null) {
        onTableSold?.(fromTable.orderId);
      }
      setFromQuote(null);
      setFromTable(null);
      setCustomer(null);
      ownerPin.current = undefined;
      dispatch({ type: 'clear' });
      setNotice(null);
      onCashChanged();
    }
  };

  const clearLookup = (): void => {
    if (inputRef.current !== null) {
      inputRef.current.value = '';
    }
    detector.reset();
    search.clear();
  };

  const addForCustomer = (product: CatalogProduct, submittedText: string, multiplierForProduct: number | null): void => {
    // A product of a member is priced with his list before it goes onto the sale, so the total never jumps afterwards.
    if (customer !== null && clubApi !== undefined && sale.listPrices != null && !pricedForCustomer.current.has(product.id)) {
      pricedForCustomer.current.add(product.id);
      clubApi
        .pricesFor(customer.id, [product.id])
        .then((result) => {
          if (result !== null) {
            dispatch({ type: 'set-list-prices', listPrices: { name: result.priceListName, prices: result.prices } });
          }
        })
        .catch(() => undefined)
        .finally(() => addPricedProduct(product, submittedText, multiplierForProduct));
      return;
    }
    addPricedProduct(product, submittedText, multiplierForProduct);
  };

  /** Adds a product with the quantity typed before `*`: 12 pieces, or 2.5 m without asking again (E1-72). */
  const addMultiplied = (product: CatalogProduct, milli: number): void => {
    const quantity = multipliedQuantity(product, milli);
    if (quantity.status === 'invalid') {
      setNotice(quantity.message);
    } else if (quantity.status === 'confirm') {
      setMeasuringText(formatQuantity({ milli, unit: product.unit }).replace(/ \S+$/u, ''));
      setMeasuring(product);
    } else {
      addWithOptions(product, quantity.milli);
    }
  };

  /**
   * Adds a product, asking first for its options when it has them (F4-14). A product without options goes in directly,
   * as it always did.
   *
   * @param product the product
   * @param quantityMilli how many, or undefined for one
   */
  const addWithOptions = (product: CatalogProduct, quantityMilli: number | undefined): void => {
    const groups = product.modifierGroups;
    if (groups !== undefined && groups.length > 0) {
      setChoosingModifiers({ product: { ...product, modifierGroups: groups }, quantityMilli });
    } else {
      dispatch({ type: 'add-product', product, ...(quantityMilli === undefined ? {} : { quantityMilli }) });
    }
  };

  const addProduct = (product: CatalogProduct, submittedText: string): void => {
    // The multiplier belongs to this product only, even if the next scan arrives before this one is added.
    const multiplierForProduct = multiplier.current;
    setMultiplier(null);
    addForCustomer(product, submittedText, multiplierForProduct);
  };

  const addPricedProduct = (product: CatalogProduct, submittedText: string, multiplierForProduct: number | null): void => {
    setNotice(null);
    const scanned = product.packagings?.find((packaging) => packaging.id === product.scannedPackagingId);
    const shared = product.scannedChoices;
    if (shared !== undefined && product.packagings !== undefined) {
      // One code, several presentations of the same product: only those are offered, the base unit first (E1-85).
      const packagings = product.packagings.filter((packaging) => shared.packagingIds.includes(packaging.id));
      setChoosingPackaging({ product: { ...product, packagings }, multiplierMilli: multiplierForProduct, sharedCode: { includesBase: shared.includesBase } });
    } else if (scanned !== undefined && multiplierForProduct === null && isFractionalPackaging(scanned, product.unit)) {
      setCountingPieces({ product, packaging: scanned });
    } else if (scanned !== undefined) {
      // The code of a package adds the package, without asking (E1-71).
      addPackaging(product, scanned, multiplierForProduct);
    } else if (product.packagings !== undefined && product.packagings.length > 0) {
      setChoosingPackaging({ product: { ...product, packagings: product.packagings }, multiplierMilli: multiplierForProduct });
    } else {
      addInBaseUnit(product, multiplierForProduct);
    }
    // The cashier may already be typing the next product, and that text must stay.
    if (inputRef.current?.value.trim() === submittedText) {
      inputRef.current.value = '';
      detector.reset();
    }
    search.clear();
  };

  const addInBaseUnit = (product: CatalogProduct, multiplierForProduct: number | null): void => {
    if (multiplierForProduct !== null) {
      addMultiplied(product, multiplierForProduct);
    } else if (needsMeasuring(product)) {
      // What is measured is not added until the cashier says how much, and sees what it costs (RF-012).
      setMeasuring(product);
    } else {
      addWithOptions(product, undefined);
    }
  };

  /**
   * Adds whole packages of a product: the line stays in the base unit, at the price per unit of the package (E1-71).
   *
   * @param product the product, at the price its line is charged at
   * @param packaging the package chosen or scanned
   * @param multiplierForProduct how many packages, typed before `*`, or null for one
   */
  const addPackaging = (product: CatalogProduct, packaging: ProductPackaging, multiplierForProduct: number | null): void => {
    const countMilli = multiplierForProduct ?? 1000;
    if (countMilli % 1000 !== 0) {
      setNotice(WHOLE_PACKAGES);
      return;
    }
    dispatch({
      type: 'add-product',
      product: { ...product, unitPriceE4: packagingUnitPriceE4(packaging, product.unit, product.unitPriceE4) },
      quantityMilli: (countMilli / 1000) * packaging.unitsMilli,
      packaging: { id: packaging.id, name: packaging.name, unitsMilli: packaging.unitsMilli, hasOwnPrice: packaging.packagePriceCents !== null },
    });
  };

  const choosePackaging = (packaging: ProductPackaging | null): void => {
    if (choosingPackaging === null) {
      return;
    }
    const { product, multiplierMilli: chosenMultiplier } = choosingPackaging;
    setChoosingPackaging(null);
    if (packaging === null) {
      addInBaseUnit(product, chosenMultiplier);
    } else if (chosenMultiplier === null && isFractionalPackaging(packaging, product.unit)) {
      // One nail is rarely what is asked for: the cashier says how many, and the line moves their weight (E1-75).
      setCountingPieces({ product, packaging });
    } else {
      addPackaging(product, packaging, chosenMultiplier);
    }
  };

  const submitLookup = async (text: string, fromScanner: boolean): Promise<void> => {
    try {
      const product = await posApi.findProductByCode(text);
      if (product !== null) {
        addProduct(product, text);
      } else if (fromScanner) {
        setNotice(notFoundMessage(text));
        setMissing({ text, fromScanner });
      } else {
        await addHighlightedOrShowResults(text);
      }
    } catch {
      showCatalogFailure();
    }
  };

  const addHighlightedOrShowResults = async (text: string): Promise<void> => {
    const highlighted = search.highlightedFor(text);
    if (highlighted !== null) {
      addProduct(highlighted, text);
      return;
    }
    const results = await search.searchNow(text);
    if (results.length === 0) {
      setNotice(notFoundMessage(text));
      setMissing({ text, fromScanner: false });
    }
  };

  const handleEnter = (): void => {
    const text = inputRef.current?.value.trim() ?? '';
    const fromScanner = detector.isScan();
    detector.reset();
    if (text === '') {
      return;
    }
    if (fromScanner && inputRef.current !== null) {
      // A scan is never edited, and emptying the box now leaves it ready for the next one.
      inputRef.current.value = '';
      search.clear();
    }
    void submitLookup(text, fromScanner);
  };

  const handleLineKey = (event: KeyboardEvent): boolean => {
    if (inputRef.current?.value !== '') {
      return false;
    }
    if (event.key === '+') {
      dispatch({ type: 'change-quantity', units: 1 });
    } else if (event.key === '-') {
      dispatch({ type: 'change-quantity', units: -1 });
    } else if (event.key === 'Delete' && !event.shiftKey && !event.ctrlKey && !event.altKey) {
      dispatch({ type: 'remove-selected' });
    } else {
      return false;
    }
    return true;
  };

  /**
   * `*` after a number keeps it as the quantity of the next product; `*` in an empty box changes the quantity of the
   * selected line (E1-72).
   *
   * @returns true when the key was used, false when it is typed as part of a name
   */
  const handleMultiplierKey = (): boolean => {
    const text = inputRef.current?.value ?? '';
    if (text.trim() === '') {
      openLineQuantity();
      return true;
    }
    const reading = readMultiplier(text);
    if (reading.status === 'not-a-number') {
      return false;
    }
    if (reading.status === 'invalid') {
      setNotice(reading.message);
      return true;
    }
    clearLookup();
    setMultiplier(reading.milli);
    setNotice(null);
    return true;
  };

  const handleArrow = (offset: 1 | -1): void => {
    if (search.results.length > 0) {
      search.moveHighlight(offset);
    } else {
      dispatch({ type: 'move-selection', offset });
    }
  };

  const runAction = (action: KeyAction): void => {
    switch (action) {
      case 'checkout':
        void startCheckout();
        return;
      case 'misc':
        setIsAddingMisc(true);
        return;
      case 'linePrice':
        openLinePrice();
        return;
      case 'lineQuantity':
        openLineQuantity();
        return;
      case 'cancelSale':
        askToCancelSale();
        return;
      case 'newProduct':
        openNewProduct();
        return;
      case 'productPanel':
        openProductPanel();
        return;
      case 'cash':
        onOpenCash();
        return;
      case 'returns':
        onOpenReturns();
        return;
      case 'salesHistory':
        onOpenSalesHistory?.();
        return;
      case 'quotes':
        onOpenQuotes?.();
        return;
      case 'repairs':
        onOpenRepairs?.();
        return;
      case 'transfers':
        onOpenTransfers?.();
        return;
      case 'tables':
        onOpenTables?.();
        return;
      case 'customers':
        onOpenCustomers?.();
        return;
      case 'layaways':
        onOpenLayaways?.();
        return;
      case 'receivables':
        onOpenReceivables?.();
        return;
      case 'club':
        onOpenClub?.();
        return;
      case 'missingItems':
        onOpenMissingItems?.(missing?.text ?? '');
        setMissing(null);
        return;
      case 'missingCosts':
        onOpenMissingCosts?.();
        return;
      case 'reprint':
        void reprintLast();
        return;
      case 'dashboard':
        onOpenDashboard?.();
        return;
      case 'supplierOrder':
        onOpenSupplierOrder?.();
        return;
      case 'receiveGoods':
        onOpenReceiving?.();
        return;
      case 'admin':
        onOpenAdmin();
        return;
      case 'appearance':
        onOpenAppearance();
        return;
      case 'settings':
        onOpenSettings?.();
        return;
      case 'signOut':
        onSignOut();
        return;
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (handleLineKey(event)) {
      event.preventDefault();
      return;
    }
    switch (event.key) {
      case 'Enter':
        event.preventDefault();
        handleEnter();
        return;
      case 'Escape':
        event.preventDefault();
        clearLookup();
        setMultiplier(null);
        setNotice(null);
        setMissing(null);
        return;
      case MULTIPLIER_KEY:
        if (handleMultiplierKey()) {
          event.preventDefault();
          return;
        }
        detector.recordCharacter(event.timeStamp);
        return;
      case 'ArrowDown':
        event.preventDefault();
        handleArrow(1);
        return;
      case 'ArrowUp':
        event.preventDefault();
        handleArrow(-1);
        return;
      default: {
        const action = actionOf(keymap, event);
        if (action !== null) {
          event.preventDefault();
          // A dialog that is open owns its keys: the same key may mean something else there.
          if (!isKeyboardElsewhere) {
            runAction(action);
          }
          return;
        }
        if (isPrintableKey(event)) {
          detector.recordCharacter(event.timeStamp);
        } else if (event.key === 'Backspace' || event.key === 'Delete') {
          detector.recordEdit();
        }
      }
    }
  };

  const handleInput = (): void => {
    setNotice(null);
    setMissing(null);
    setInfo(null);
    const text = inputRef.current?.value.trim() ?? '';
    if (text === '') {
      detector.reset();
      search.clear();
    } else {
      search.schedule(text);
    }
  };

  // A click anywhere takes the focus away, and the next scan must still land in the box.
  const handleBlur = (): void => {
    window.setTimeout(() => {
      // A dialog or a menu of the top bar (E1-67) keeps the keyboard; anything else gives it back to the lookup box.
      if (document.querySelector("dialog[open], [role='menu']") === null) {
        inputRef.current?.focus();
      }
    });
  };

  const handleChooseResult = (product: CatalogProduct): void => {
    addProduct(product, inputRef.current?.value.trim() ?? '');
  };

  const handleSelectLine = useCallback((lineKey: string) => dispatch({ type: 'select', lineKey }), []);

  const isListOpen = search.results.length > 0;
  const message = notice ?? sale.problem;

  return (
    <main className="sale">
      <section className="sale-ticket" aria-label="Productos de la venta">
        <div className="lookup">
          <svg className="lookup-glyph" viewBox="0 0 24 16" aria-hidden="true">
            <path d="M1 0h2v16H1zM5 0h1v16H5zM8 0h3v16H8zM13 0h1v16h-1zM16 0h2v16h-2zM20 0h1v16h-1zM22 0h1v16h-1z" />
          </svg>
          <input
            ref={inputRef}
            className="lookup-input"
            type="text"
            role="combobox"
            aria-label="Buscar producto"
            aria-autocomplete="list"
            aria-expanded={isListOpen}
            aria-controls={isListOpen ? SEARCH_RESULTS_ID : undefined}
            aria-activedescendant={isListOpen ? resultOptionId(search.highlightedIndex) : undefined}
            autoComplete="off"
            spellCheck={false}
            maxLength={MAX_LOOKUP_TEXT_LENGTH}
            placeholder="Escanea el código o escribe el nombre del producto"
            onInput={handleInput}
            onKeyDown={handleKeyDown}
            onBlur={handleBlur}
          />
          {multiplierMilli !== null && (
            <span className="lookup-multiplier" role="status" aria-label="Cantidad del siguiente producto" title="Esc la quita">
              {formatMultiplier(multiplierMilli)}
            </span>
          )}
          {isListOpen && (
            <SearchResults results={search.results} highlightedIndex={search.highlightedIndex} onChoose={handleChooseResult} />
          )}
        </div>
        {message !== null && (
          <p className="notice" role="alert">
            {message}
          </p>
        )}
        {missing !== null && (productApi !== undefined || onOpenMissingItems !== undefined) && (
          <p className="not-found-actions">
            {productApi !== undefined && (
              <button type="button" className="button" tabIndex={-1} onClick={openNewProduct}>
                Dar de alta «{missing.text}» <kbd>{comboLabel(keymap.newProduct)}</kbd>
              </button>
            )}
            {onOpenMissingItems !== undefined && !missing.fromScanner && (
              <button type="button" className="button" tabIndex={-1} onClick={() => runAction('missingItems')}>
                Anotar como faltante <kbd>{comboLabel(keymap.missingItems)}</kbd>
              </button>
            )}
          </p>
        )}
        {fromQuote !== null && (
          <p className="quote-sale-banner" aria-label="Venta de cotización">
            Cotización {fromQuote.folio}
          </p>
        )}
        {info !== null && (
          <p className="notice notice-info" role="status">
            {info}
          </p>
        )}
        <CouponField posApi={posApi} customerId={customer?.id ?? null} coupon={coupon} onCouponChange={setCoupon} onDone={() => inputRef.current?.focus()} />
        {customersApi !== undefined && user !== undefined && (
          <p className="sale-customer" aria-label="Cliente de la venta">
            {customer === null ? 'Sin cliente' : `Cliente: ${customer.name}`}
            {customer !== null && sale.listPrices != null && <span className="sale-customer-list"> · precio {sale.listPrices.name}</span>}{' '}
            <button type="button" className="button" tabIndex={-1} onClick={() => setIsPickingCustomer(true)}>
              {customer === null ? 'Asignar cliente' : 'Cambiar cliente'}
            </button>
            {customer !== null && (
              <button type="button" className="button" tabIndex={-1} onClick={() => setCustomer(null)}>
                Quitar cliente
              </button>
            )}
            {customer !== null && layawaysApi !== undefined && sale.lines.length > 0 && !sale.lines.some((line) => isMiscLineId(line.product.id) || line.packaging !== undefined || isComposed(line.product)) && (
              <button type="button" className="button" tabIndex={-1} onClick={() => setIsSettingAside(true)}>
                Apartar
              </button>
            )}
          </p>
        )}
        <SaleLines lines={promoted.lines} selectedLineKey={sale.selectedLineKey} onSelect={handleSelectLine} noteOf={lotNoteOf} />
      </section>
      <SaleSummary lineCount={sale.lines.length} totals={promoted.totals} savedCents={savedCents} />
      {isPickingCustomer && customersApi !== undefined && user !== undefined && (
        <CustomersDialog
          api={customersApi}
          user={user}
          onPick={(picked) => {
            setCustomer(picked);
            setIsPickingCustomer(false);
          }}
          onClose={() => setIsPickingCustomer(false)}
          {...(accountsApi === undefined ? {} : { accountsApi })}
          {...(clubApi === undefined ? {} : { clubApi })}
        />
      )}
      {isSettingAside && customer !== null && layawaysApi !== undefined && (
        <NewLayawayDialog
          api={layawaysApi}
          customerName={customer.name}
          totalCents={sale.totals.totalCents}
          request={{
            customerId: customer.id,
            lines: sale.lines.map(({ product, quantity }) => ({ productId: product.id, quantityMilli: quantity.milli, unitPriceE4: product.unitPriceE4 })),
          }}
          onCreated={(layaway: Layaway) => {
            setIsSettingAside(false);
            setCustomer(null);
            setFromQuote(null);
            dispatch({ type: 'clear' });
            setNotice(null);
            setInfo(`Apartado ${layaway.folio} para ${layaway.customerName}. Falta ${formatCents(layaway.balanceCents)}; vence el ${layaway.expiresOn}.`);
            onCashChanged();
          }}
          onCancel={() => setIsSettingAside(false)}
        />
      )}
      {controls !== null && traceabilityApi !== undefined && (
        <SaleControlsDialog
          needsAge={controls.needsAge}
          serialLines={controls.serialLines}
          checkSerial={traceabilityApi.checkSerial}
          prescription={controls.prescription}
          onConfirm={(serialsByLine, prescription) => {
            prescriptionRef.current = prescription ?? prescriptionRef.current;
            const next = { ...traceChoicesRef.current };
            for (const [lineKey, serialNumbers] of Object.entries(serialsByLine)) {
              next[lineKey] = { ...next[lineKey], serialNumbers };
            }
            updateTraceChoices(next);
            isAgeConfirmed.current = isAgeConfirmed.current || controls.needsAge;
            setControls(null);
            setResumeCheckout((count) => count + 1);
          }}
          onCancel={() => setControls(null)}
        />
      )}
      {controls !== null && traceabilityApi === undefined && (controls.needsAge || controls.prescription !== null) && (
        <SaleControlsDialog
          needsAge={controls.needsAge}
          serialLines={[]}
          checkSerial={() => Promise.resolve({ status: 'new' })}
          prescription={controls.prescription}
          onConfirm={(_serials, prescription) => {
            prescriptionRef.current = prescription ?? prescriptionRef.current;
            isAgeConfirmed.current = isAgeConfirmed.current || controls.needsAge;
            setControls(null);
            setResumeCheckout((count) => count + 1);
          }}
          onCancel={() => setControls(null)}
        />
      )}
      {pickingLot !== null && (
        <LotPickerDialog
          productName={pickingLot.product.name}
          unit={pickingLot.product.unit}
          lots={lotsByProduct[pickingLot.product.id] ?? []}
          chosenLotId={traceChoices[pickingLot.lineKey]?.lotId ?? null}
          today={businessToday()}
          onChoose={(lotId) => {
            const { lotId: _previous, ...rest } = traceChoicesRef.current[pickingLot.lineKey] ?? {};
            updateTraceChoices({ ...traceChoicesRef.current, [pickingLot.lineKey]: lotId === null ? rest : { ...rest, lotId } });
            setPickingLot(null);
          }}
          onCancel={() => setPickingLot(null)}
        />
      )}
      {isAddingMisc && <MiscItemDialog isOwner={isOwner} onAdd={addMiscItem} onCancel={() => setIsAddingMisc(false)} />}
      {isPricingLine && sale.lines.some((line) => lineKeyOf(line) === sale.selectedLineKey) && (
        <LinePriceDialog
          line={sale.lines.find((line) => lineKeyOf(line) === sale.selectedLineKey)!}
          onConfirm={finishLinePrice}
          onCancel={() => setIsPricingLine(false)}
        />
      )}
      {isCancelling && (
        <ConfirmDialog title="¿Cancelar esta venta?" confirmLabel="Sí, cancelar la venta" isDangerous onConfirm={cancelSale} onCancel={() => setIsCancelling(false)}>
          <p>
            {sale.lines.length === 1 ? 'Se quita el producto' : `Se quitan los ${String(sale.lines.length)} productos`} de la venta. No se cobró nada todavía, así que no hay nada que devolver.
          </p>
        </ConfirmDialog>
      )}
      {newProduct !== null && productApi !== undefined && (
        <NewProductDialog
          posApi={posApi}
          productApi={productApi}
          isOwner={isOwner}
          initialValues={newProduct.initial}
          onCreated={finishNewProduct}
          onCancel={() => setNewProduct(null)}
          {...(catalogApi === undefined || !isOwner ? {} : { catalogApi })}
        />
      )}
      {productPanel !== null && productApi !== undefined && (
        <ProductPanelDialog
          posApi={posApi}
          productApi={productApi}
          {...(pricingApi === undefined ? {} : { pricingApi })}
          {...(purchasingApi === undefined ? {} : { purchasingApi })}
          isOwner={isOwner}
          {...(catalogApi === undefined || !isOwner ? {} : { catalogApi })}
          {...(traceabilityApi === undefined ? {} : { traceabilityApi })}
          initialProduct={productPanel.product}
          onClose={() => {
            setProductPanel(null);
            // What the lookup box listed may now be out of date: a name, a code or a state changed.
            clearLookup();
          }}
        />
      )}
      {measuring !== null && (
        <QuantityDialog
          product={atChargedPrice(measuring, sale)}
          initialText={measuringText}
          onConfirm={confirmQuantity}
          onCancel={() => {
            setMeasuring(null);
            setMeasuringText('');
          }}
        />
      )}
      {choosingPackaging !== null && (
        <PackagingPicker
          product={choosingPackaging.product}
          includesBase={choosingPackaging.sharedCode?.includesBase ?? true}
          isSharedCode={choosingPackaging.sharedCode !== undefined}
          multiplierText={choosingPackaging.multiplierMilli === null ? null : formatMultiplier(choosingPackaging.multiplierMilli)}
          onChoose={choosePackaging}
          onCancel={() => setChoosingPackaging(null)}
        />
      )}
      {choosingModifiers !== null && (
        <ModifierPicker
          product={choosingModifiers.product}
          onConfirm={(modifiers) => {
            const { product, quantityMilli } = choosingModifiers;
            setChoosingModifiers(null);
            dispatch({ type: 'add-product', product, modifiers, ...(quantityMilli === undefined ? {} : { quantityMilli }) });
          }}
          onCancel={() => setChoosingModifiers(null)}
        />
      )}
      {countingPieces !== null && (
        <QuantityDialog
          product={piecesProduct(countingPieces.product, countingPieces.packaging)}
          title={`¿Cuántas de ${countingPieces.product.name}? (${countingPieces.packaging.name.trim()})`}
          onConfirm={(countMilli) => {
            setCountingPieces(null);
            addPackaging(countingPieces.product, countingPieces.packaging, countMilli);
          }}
          onCancel={() => setCountingPieces(null)}
        />
      )}
      {isChangingQuantity && sale.lines.some((line) => lineKeyOf(line) === sale.selectedLineKey) && (
        <LineQuantityDialog line={sale.lines.find((line) => lineKeyOf(line) === sale.selectedLineKey)!} onConfirm={finishLineQuantity} onCancel={() => setIsChangingQuantity(false)} />
      )}
      {savedSale !== null && <CheckoutDialog posApi={posApi} sale={savedSale} onFinished={finishCheckout} customerName={customer?.name ?? null} {...(clubApi === undefined ? {} : { clubApi })} />}
    </main>
  );
}

/**
 * Asks for the new quantity of a line of the sale, starting from the one it has (E1-72).
 *
 * @param props.line the line whose quantity changes
 * @param props.onConfirm receives the quantity in thousandths
 * @param props.onCancel called with Esc
 * @returns the dialog
 */
function LineQuantityDialog({ line, onConfirm, onCancel }: { readonly line: SaleState['lines'][number]; readonly onConfirm: (quantityMilli: number) => void; readonly onCancel: () => void }): ReactElement {
  const { packaging } = line;
  if (packaging !== undefined) {
    // A line of a package is counted in packages, each priced at what one package is charged (E1-71).
    const packages = line.quantity.milli / packaging.unitsMilli;
    return (
      <QuantityDialog
        product={{ ...line.product, unit: 'piece', unitPriceE4: Math.round(line.totals.totalCents / packages) * 100 }}
        title={
          isFractionalPackaging(packaging, line.product.unit) ? `¿Cuántas de ${line.product.name}? (${packaging.name})` : `Paquetes de ${line.product.name}: ${packaging.name}`
        }
        initialText={String(packages)}
        confirmLabel="Cambiar"
        onConfirm={(packagesMilli) => onConfirm((packagesMilli / 1000) * packaging.unitsMilli)}
        onCancel={onCancel}
      />
    );
  }
  return (
    <QuantityDialog
      product={line.product}
      title={`Cantidad de ${line.product.name}`}
      initialText={formatQuantity(line.quantity).replace(/ \S+$/u, '')}
      confirmLabel="Cambiar"
      onConfirm={onConfirm}
      onCancel={onCancel}
    />
  );
}

/**
 * The product as the dialog that counts its pieces sees it (E1-75, ADR 0109): whole pieces at what one is charged. Its id
 * is its own, so the way pieces are typed is remembered apart from the way kilos are.
 *
 * @param product the product stocked by a measured unit
 * @param packaging its presentation that is a part of that unit
 * @returns a product counted in pieces at the price of one
 */
function piecesProduct(product: CatalogProduct, packaging: ProductPackaging): CatalogProduct {
  const eachE4 = priceEachE4(packagingUnitPriceE4(packaging, product.unit, product.unitPriceE4), packaging.unitsMilli);
  return { ...product, id: `${product.id}#${packaging.id}`, unit: 'piece', unitPriceE4: eachE4 };
}

/**
 * A product at the price the sale charges it: a line that already has it keeps its special price, so the quantity
 * dialog shows the amount, and turns an amount into a quantity, at that price (E1-64).
 *
 * @param product the product as the catalog has it
 * @param sale the sale being rung up
 * @returns the product, with the price of its line if the sale has one
 */
function atChargedPrice(product: CatalogProduct, sale: SaleState): CatalogProduct {
  const line = sale.lines.find((current) => current.product.id === product.id);
  const chargedPriceE4 = line?.product.unitPriceE4 ?? sale.listPrices?.prices[product.id] ?? product.unitPriceE4;
  return chargedPriceE4 === product.unitPriceE4 ? product : { ...product, unitPriceE4: chargedPriceE4 };
}
