import type { Quantity, TaxRate, Unit } from '@pos-saas/money';

import type { CreditRefusal } from './accounts';
import type { PointsRefusal } from './club';
import type { ProductPackaging } from './packaging';
import type { Appearance } from './appearance';
import type { CaptureDayRequest, PastCaptureDay } from './capture-day';
import type { BackupOutcome, BackupStatus, ImportOutcome, RestoreOutcome } from './admin-api';
import type { LoginResult, UserRole, UserSummary } from './auth';
import type { AdjustStockRequest, AdjustStockResult, Kardex, LedgerCheck } from './inventory-api';
import type { DailyReport } from './report-api';
import type { FindReturnableResult, ReturnRequest, ReturnResult } from './returns-api';
import type {
  CashMovementRequest,
  CashMovementResult,
  CashStatus,
  CloseCashRequest,
  CloseCashResult,
  OpenCashResult,
} from './cash-api';
import type { PaymentPlan } from './payment-plan';
import type { PromotionRuleRecord } from './promotions';
import type { SalePrescription } from './prescription';
import type { ModifierGroup, RecipeIngredient, SaleModifier } from './composition';

/** Channels between the preload bridge and the main process. */
export const IPC_CHANNELS = {
  getAppInfo: 'app:get-info',
  getAuthState: 'auth:get-state',
  setupOwner: 'auth:setup-owner',
  login: 'auth:login',
  logout: 'auth:logout',
  createUser: 'auth:create-user',
  importCatalog: 'admin:import-catalog',
  getBackupStatus: 'admin:backup-status',
  configureBackup: 'admin:configure-backup',
  backupNow: 'admin:backup-now',
  restoreBackup: 'admin:restore-backup',
  getKardex: 'inventory:get-kardex',
  adjustStock: 'inventory:adjust',
  checkLedger: 'inventory:check-ledger',
  getDailyReport: 'reports:daily',
  findReturnableSale: 'returns:find-sale',
  createReturn: 'returns:create',
  getCashStatus: 'cash:get-status',
  openCashSession: 'cash:open',
  recordCashMovement: 'cash:record-movement',
  closeCashSession: 'cash:close',
  setWithdrawalLimit: 'cash:set-limit',
  findProductByCode: 'catalog:find-by-code',
  searchProducts: 'catalog:search',
  getPriceInfo: 'catalog:get-price-info',
  changePrice: 'catalog:change-price',
  createProduct: 'catalog:create-product',
  findProducts: 'catalog:find-products',
  getProductDetail: 'catalog:get-product-detail',
  updateProduct: 'catalog:update-product',
  listGivenUpProducts: 'catalog:list-given-up-products',
  previewReactivation: 'catalog:preview-reactivation',
  reactivateProduct: 'catalog:reactivate-product',
  listPackagings: 'catalog:list-packagings',
  savePackaging: 'catalog:save-packaging',
  removePackaging: 'catalog:remove-packaging',
  listMissingCosts: 'catalog:list-missing-costs',
  getAppearance: 'appearance:get',
  saveAppearance: 'appearance:save',
  savePendingSale: 'sales:save-pending',
  checkoutSale: 'sales:checkout',
  reprintLastTicket: 'sales:reprint-last',
  peekCardFolio: 'sales:peek-card-folio',
  printSaleTicket: 'sales:print-ticket',
  listPendingSales: 'sales:list-pending',
  listPromotionRules: 'sales:list-promotion-rules',
  claimCoupon: 'sales:claim-coupon',
  releaseCoupon: 'sales:release-coupon',
  confirmPendingSale: 'sales:confirm-pending',
  cancelPendingSale: 'sales:cancel-pending',
} as const;

/** Longest text the screen can look up, which is more than any barcode or product name a person would enter. */
export const MAX_LOOKUP_TEXT_LENGTH = 100;

/** Facts about the running app that the screen may show. */
export interface AppInfo {
  readonly version: string;
}

/** A product as the sale screen needs it. Its amounts follow the scales of ADR 0011. */
export interface CatalogProduct {
  /** UUIDv7 of the product. */
  readonly id: string;
  readonly name: string;
  readonly unit: Unit;
  /** Price per unit with VAT, in ten-thousandths of a peso: $12.50 is 125000. */
  readonly unitPriceE4: number;
  readonly taxRate: TaxRate;
  /** The other ways it is sold, such as a package of 100 (E1-71). Absent when it has none. */
  readonly packagings?: readonly ProductPackaging[];
  /** The packaging whose own barcode was scanned, so the sale adds it without asking which one (E1-71). */
  readonly scannedPackagingId?: string;
  /**
   * The ways of selling this product that share the scanned barcode, when there are two or more (E1-85, ADR 0128): the
   * base unit, if the code is also the product's, and the packagings that have it. The sale asks which one, base first.
   */
  readonly scannedChoices?: ScannedChoices;
  /** How its stock is followed when it is not a plain product: by lot and expiry, or by serial (F4-16, F4-17, ADR 0148). */
  readonly tracking?: 'lot' | 'serial';
  /** The cashier confirms the age of the buyer once per sale that has it (F4-20). */
  readonly ageRestricted?: true;
  /** The sale asks for the medical prescription, and keeps it when `retained` (F4-21, ADR 0158). Absent for every other product. */
  readonly prescription?: 'required' | 'retained';
  /**
   * What one unit takes out of each ingredient, for a product made at the moment such as a crepe (F4-13, ADR 0152). Its
   * own stock does not move; its ingredients do. Absent for every other product.
   */
  readonly recipe?: readonly RecipeIngredient[];
  /** The groups of options the customer chooses from, such as toppings (F4-14). Absent when it has none. */
  readonly modifierGroups?: readonly ModifierGroup[];
}

/** The presentations of one product that a single barcode matched (E1-85). */
export interface ScannedChoices {
  /** Whether the product itself has the code, so its base unit is one of the choices, and the first. */
  readonly includesBase: boolean;
  /** The packagings that have the code, smallest first. */
  readonly packagingIds: readonly string[];
}

/** A sale the screen wants saved before anything is charged. The prices come from the catalog, not from the screen. */
export interface PendingSaleRequest {
  /** A UUID the screen creates once per sale. Sending it again returns the same sale instead of a second one. */
  readonly idempotencyKey: string;
  readonly lines: readonly PendingSaleRequestLine[];
  /** The total the customer sees, in cents. If the catalog gives another total, the sale is not saved. */
  readonly expectedTotalCents: number;
  /** The PIN of the owner, when a cashier sells a miscellaneous item. The owner needs no PIN. */
  readonly ownerPin?: string;
  /** The customer the cashier attached to the sale, if any (F2-04). */
  readonly customerId?: string;
  /** The cashier confirmed that the buyer is of age, which a sale with a restricted product needs (F4-20, ADR 0148). */
  readonly ageConfirmed?: boolean;
  /** The coupon the register holds for this sale, from `claimCoupon` (F3-15, ADR 0153). */
  readonly couponRedemptionId?: string;
  /** The medical prescription, captured once for a sale with a product that asks for it (F4-21, ADR 0158). */
  readonly prescription?: SalePrescription;
  /** The open check of a table this sale charges, and which of its lines (F4-19, ADR 0158). */
  readonly tableCheck?: TableCheckToCharge;
}

/** The part of the open check of a table a sale charges: some of its lines, or all of them. */
export interface TableCheckToCharge {
  /** UUIDv7 of the check. */
  readonly orderId: string;
  /** UUIDv7 of each line of the check the sale charges, in the order of the sale. */
  readonly lineIds: readonly string[];
}

/** A coupon the cashier wants to use in the sale on the screen (F3-15, ADR 0153). */
export interface ClaimCouponRequest {
  /** As the customer said it; spaces at the ends and small letters do not matter. */
  readonly code: string;
  /** The customer attached to the sale, which a coupon with a limit per buyer needs. */
  readonly customerId?: string;
}

/** A coupon the register holds for the sale on the screen: the core set one use aside, or it was accepted offline. */
export interface HeldCoupon {
  /** UUIDv7 of the use, which the sale carries so the core counts it once. */
  readonly redemptionId: string;
  readonly code: string;
  readonly name: string;
  /** The rule a coupon of a percent or an amount adds to the sale; none for a coupon that unlocks a rule. */
  readonly rules: readonly PromotionRuleRecord[];
  /** The rule marked `couponOnly` that the coupon unlocks; none for a percent or an amount. */
  readonly unlockedRuleIds: readonly string[];
  /** True when it was accepted without internet, from the copy this register validated online. */
  readonly offline: boolean;
}

/** Why a coupon cannot be used. */
export type CouponRefusal =
  | 'invalid_code'
  | 'coupon_not_found'
  | 'coupon_inactive'
  | 'coupon_not_started'
  | 'coupon_expired'
  | 'coupon_exhausted'
  | 'coupon_buyer_limit'
  | 'coupon_customer_required'
  | 'coupon_rule_unavailable'
  | 'offline_single_use'
  | 'offline_unavailable';

/** What asking for a coupon gives back. */
export type ClaimCouponResult =
  | { readonly status: 'held'; readonly coupon: HeldCoupon }
  | { readonly status: 'refused'; readonly reason: CouponRefusal; readonly message: string };

/** A line of a sale to save: a product of the catalog, or a miscellaneous item with a price the person typed (RF-003). */
export type PendingSaleRequestLine =
  | {
      readonly productId: string;
      /** Thousandths of the base unit of the product: 3.275 m is 3275. */
      readonly quantityMilli: number;
      /**
       * The price per unit the cashier saw when adding the product, in ten-thousandths. The main process prices with the
       * catalog and only honors this one if it is the price the owner just replaced (E1-39, ADR 0047). For a product with
       * options it is the price of the product alone, without what the options add (ADR 0152).
       */
      readonly unitPriceE4?: number;
      /**
       * A price for this sale only, in ten-thousandths of a peso. The label on the shelf said one price and the register
       * another, and the cashier charges what the customer saw. The catalog keeps its price, and the change of the base
       * price is made from the panel of the product. It is written in the audit log with who did it.
       */
      readonly saleUnitPriceE4?: number;
      /**
       * The packaging the line was sold in (E1-71). The quantity is still in the base unit and must be whole packages; the
       * main process prices it with the packaging, so the screen cannot choose the price.
       */
      readonly packagingId?: string;
      /** One serial per piece of a product followed by serial (F4-17). */
      readonly serialNumbers?: readonly string[];
      /** The lot the cashier chose for a product followed by lot; without it the register takes FEFO (F4-16). */
      readonly lotId?: string;
      /** The options the customer chose, for a product with modifiers (F4-14); the main process prices them. */
      readonly modifierOptionIds?: readonly string[];
    }
  | {
      /** What it is, as it will appear on the ticket. */
      readonly miscellaneous: { readonly name: string; readonly unitPriceE4: number };
      /** Thousandths of a piece, always a whole number of pieces. */
      readonly quantityMilli: number;
    };

/** One product of a sale waiting to be resolved. */
export interface PendingSaleLine {
  readonly productName: string;
  readonly quantity: Quantity;
  /** Price per unit with VAT, in ten-thousandths of a peso. */
  readonly unitPriceE4: number;
  /** What the customer pays for the line, in cents. */
  readonly totalCents: number;
  /** The package it was sold in, to show «1 paquete de 100» (E1-71). Absent for the base unit. */
  readonly packaging?: { readonly name: string; readonly unitsMilli: number };
  /** The options it was sold with (F4-14). Absent when it has none. */
  readonly modifiers?: readonly SaleModifier[];
}

/** A sale saved before being charged, which nobody has confirmed or cancelled yet (ADR 0010). */
export interface PendingSale {
  /** UUIDv7 of the sale. */
  readonly id: string;
  /** When it was saved, in ISO 8601. */
  readonly occurredAt: string;
  readonly lines: readonly PendingSaleLine[];
  /** What the customer pays, in cents. */
  readonly totalCents: number;
}

/** How saving a pending sale ended. */
export type SavePendingSaleResult =
  | { readonly status: 'saved'; readonly sale: PendingSale }
  /** A product no longer exists or its price changed, so the screen shows a sale that does not match. Nothing was saved. */
  | { readonly status: 'catalog_changed' }
  /** The register is closed: nothing is sold until somebody opens it with a float (RF-024). */
  | { readonly status: 'no_cash_session' }
  /** A cashier sold a miscellaneous item without the PIN of the owner. Nothing was saved. */
  | { readonly status: 'authorization_required' }
  | { readonly status: 'wrong_pin'; readonly attemptsLeft: number }
  | { readonly status: 'locked'; readonly until: string }
  /** The sale has a product for adults and the cashier did not confirm the age of the buyer (F4-20). Nothing was saved. */
  | { readonly status: 'age_confirmation_required' }
  /** A product followed by serial needs one serial per piece, none repeated (F4-17). Nothing was saved. */
  | { readonly status: 'serial_required'; readonly productName: string }
  /** A serial was already sold or belongs to another product. Nothing was saved. */
  | { readonly status: 'serial_unavailable'; readonly serialNumber: string }
  /** The lot chosen for a line is not a lot of its product. Nothing was saved. */
  | { readonly status: 'lot_not_found' }
  /** The coupon of the sale is no longer held, or another sale already used it (F3-15). Nothing was saved. */
  | { readonly status: 'coupon_unavailable' }
  /** A product of the sale asks for the medical prescription; `retained` when the pharmacy keeps it (F4-21). Nothing was saved. */
  | { readonly status: 'prescription_required'; readonly retained: boolean }
  /** The prescription has a problem the cashier can fix, in the words the cashier reads. Nothing was saved. */
  | { readonly status: 'prescription_invalid'; readonly message: string }
  /** The check of the table changed: a line was charged, voided or moved, or the check is closed (F4-19). Nothing was saved. */
  | { readonly status: 'table_check_changed' };

/** What the customer handed over for a saved sale. The main process works out the payments and the change itself. */
export interface PaymentRequest {
  /** UUIDv7 of the saved sale. */
  readonly saleId: string;
  /** All the cash received, in cents. 0 if nothing was paid in cash. */
  readonly cashReceivedCents: number;
  readonly transfers: readonly {
    /** What the transfer paid, in cents. */
    readonly amountCents: number;
    /** The reference the bank gave. */
    readonly reference: string;
  }[];
  /** Payments on the standalone card terminal, each with the folio the cashier typed (RF-016). */
  readonly cards?: readonly {
    readonly amountCents: number;
    /** The folio of the terminal. Never a card number. */
    readonly reference: string;
  }[];
  /** What the customer leaves on credit, in cents (F2-09). */
  readonly accountCents?: number;
  /** What the customer pays with points, in cents (F2-06, ADR 0101). */
  readonly pointsCents?: number;
  /** The PIN of an owner, to sell over the limit or while the balance may be old (ADR 0097). */
  readonly ownerPin?: string;
}

/** A device that failed after the sale was completed. The sale stands. */
export interface CheckoutProblem {
  readonly device: string;
  readonly message: string;
}

/** How a request to collect a sale ended. */
export type CheckoutSaleResult =
  | {
      readonly status: 'completed';
      /** The short folio of the sale, such as `T1-000123`. It is on the ticket. */
      readonly folio: string;
      /** Cash to give back, in cents. */
      readonly changeCents: number;
      readonly problems: readonly CheckoutProblem[];
      /** What happened to the ticket: printed, waiting for the cashier to say, or not printed (ADR 0075). */
      readonly ticket: SaleTicketState;
      /** The local folio of each card of the sale, such as `TLAPC10000001` (E1-83). Absent without a card. */
      readonly cardFolios?: readonly string[];
    }
  /** What was handed over does not complete the sale (RF-014, RF-015). Nothing was recorded. */
  | { readonly status: 'payment_refused'; readonly plan: PaymentPlan }
  /** The part on credit was refused or needs the owner. Nothing was recorded. */
  | CreditRefusal
  /** The part in points was refused. Nothing was recorded. */
  | PointsRefusal;

/**
 * The ticket of a sale once it is recorded. `printed` was sent to the printer (a failure is in the problems), `ask` waits
 * for the cashier to say whether to print it, and `not_printed` stays without paper until someone prints it later.
 */
export type SaleTicketState = 'printed' | 'ask' | 'not_printed';

/** How printing the ticket of one sale ended, after the question or from the history. */
export type PrintTicketResult =
  | { readonly status: 'printed'; readonly folio: string }
  /** The sale does not exist or is not completed. */
  | { readonly status: 'not_found' }
  /** The printer did not take the job. The sale is not affected and stays without its ticket. */
  | { readonly status: 'printer_failed'; readonly folio: string; readonly message: string };

/** How asking to print the last ticket again ended. */
export type ReprintResult =
  | { readonly status: 'printed'; readonly folio: string }
  /** No sale has been completed yet, so there is no ticket to print. */
  | { readonly status: 'no_sales' }
  /** The printer did not take the job. The sale is not affected. */
  | { readonly status: 'printer_failed'; readonly folio: string; readonly message: string };

/** Who can sign in at this register and who is signed in. */
export interface AuthState {
  /** True when nobody was registered yet, so the first person must become the owner. */
  readonly needsSetup: boolean;
  readonly users: readonly UserSummary[];
  readonly current: UserSummary | null;
  /** The past day the session captures, or null when it sells today (E1-60). */
  readonly captureDay?: string | null;
  /** The days the sign-in offers, today first. Empty when only today can be sold. */
  readonly captureDays?: readonly string[];
  /** How each past day of `captureDays` stands: its unfinished session and its cuts (E1-61). */
  readonly pastDays?: readonly PastCaptureDay[];
}

/** Everything the screen can ask of the main process. */
export interface PosApi {
  /**
   * Reads the facts about the running app.
   *
   * @returns the app version, as the main process knows it
   */
  getAppInfo(): Promise<AppInfo>;

  /**
   * Asks for the file of products of Eleventa and loads it with its stock (RF-034). Only the owner.
   *
   * @returns what was loaded, or why not
   */
  importCatalog(): Promise<ImportOutcome>;

  /**
   * Reads how the backups stand: where they go, when the last one was made, and whether the last attempt failed. Only the owner.
   *
   * @returns the status
   */
  getBackupStatus(): Promise<BackupStatus>;

  /**
   * Sets up the backups: asks for a folder, keeps the passphrase, and makes the first encrypted copy. Only the owner.
   *
   * @param request the passphrase, at least 8 characters
   * @returns how it ended
   */
  configureBackup(request: { readonly passphrase: string }): Promise<BackupOutcome>;

  /**
   * Makes an encrypted copy now. Only the owner.
   *
   * @returns how it ended
   */
  backupNow(): Promise<BackupOutcome>;

  /**
   * Asks for a backup and prepares it to be used when the register restarts. Only the owner.
   *
   * @param request the passphrase the backup was made with
   * @returns staged when the backup is healthy, or why not
   */
  restoreBackup(request: { readonly passphrase: string }): Promise<RestoreOutcome>;

  /**
   * Reads the history of a product with the balance after each movement (RF-031). Only the owner.
   *
   * @param productId the UUIDv7 of the product
   * @returns the kardex, or null if the product does not exist
   */
  getKardex(productId: string): Promise<Kardex | null>;

  /**
   * Corrects a count or writes off a loss, with the reason (RF-030). Only the owner.
   *
   * @param request the product, the type, the signed quantity and the reason
   * @returns the new kardex, or why nothing was recorded
   */
  adjustStock(request: AdjustStockRequest): Promise<AdjustStockResult>;

  /**
   * Compares the stock ledger with the sales and the returns. Only the owner.
   *
   * @returns how many movements were checked and everything that does not agree
   */
  checkLedger(): Promise<LedgerCheck>;

  /**
   * Reads the report of one day: sales, average ticket, margin, returns, and what ran out or is not selling (RF-049). Only the owner.
   *
   * @param date the day as `YYYY-MM-DD`, in the time zone of the register
   * @returns the report
   */
  getDailyReport(date: string): Promise<DailyReport>;

  /**
   * Finds the completed sale a customer wants to return from the folio on their ticket (RF-019).
   *
   * @param folio what was typed, such as T1-000123 or just 123`
   * @returns the sale with what can still come back from each line, or why it was not found
   */
  findReturnableSale(folio: string): Promise<FindReturnableResult>;

  /**
   * Records a return as a record next to the sale, which never changes. The owner authorizes it, it is refused by default
   * after 30 days or for cut-to-measure products, and it can never bring back more than was sold.
   *
   * @param request the sale, what comes back from each line, the reason, and the authorization
   * @returns what to give back by each means, or why the return was refused
   */
  createReturn(request: ReturnRequest): Promise<ReturnResult>;

  /**
   * Reads how the cash of the register stands: whether it is open, what is expected in the drawer, and whether to withdraw.
   *
   * @returns the status
   */
  getCashStatus(): Promise<CashStatus>;

  /**
   * Opens the register with the cash the cashier puts in the drawer (RF-024).
   *
   * @param request the float, which may be zero
   * @returns opened, or lready_open, because there is one session at a time
   */
  openCashSession(request: { readonly floatCents: number }): Promise<OpenCashResult>;

  /**
   * Records cash going into or out of the drawer, with its reason (RF-025). A cashier needs an owner's PIN to take cash out.
   *
   * @param request the kind, the amount, the reason, and the owner's PIN when needed
   * @returns 
ecorded with the new status, or why not
   */
  recordCashMovement(request: CashMovementRequest): Promise<CashMovementResult>;

  /**
   * Makes the cut with what was counted, and closes the register (RF-027).
   *
   * @param request the bills and coins, the card and transfer vouchers, and the reason if it does not balance
   * @returns closed with the cut, or why not
   */
  closeCashSession(request: CloseCashRequest): Promise<CloseCashResult>;

  /**
   * Changes the cash level that triggers the warning to withdraw cash (RF-026). Only the owner.
   *
   * @param request the new limit, in cents
   * @returns the new status
   */
  setWithdrawalLimit(request: { readonly limitCents: number }): Promise<CashStatus>;

  /**
   * Reads who can sign in and who is signed in. Nothing else works until somebody is.
   *
   * @returns whether the register needs its owner, the people who can sign in, and the person signed in
   */
  getAuthState(): Promise<AuthState>;

  /**
   * Creates the owner of a register that has nobody. It does not sign them in.
   *
   * @param request their name and a PIN of four to eight digits
   * @returns the owner
   */
  setupOwner(request: { readonly name: string; readonly pin: string }): Promise<UserSummary>;

  /**
   * Signs a person in with their PIN. It works without internet.
   *
   * @param request the person and their PIN, and the past day to capture with the PIN of an owner when one was chosen
   * @returns ok, or why not: a wrong PIN with the tries left, a lock after five wrong ones, or a refused day (E1-60)
   */
  login(request: { readonly userId: string; readonly pin: string; readonly capture?: CaptureDayRequest }): Promise<LoginResult>;

  /**
   * Signs out whoever is signed in.
   *
   * @returns once nobody is signed in
   */
  logout(): Promise<void>;

  /**
   * Adds a person. Only the owner who is signed in can.
   *
   * @param request their name, their role, and a PIN of four to eight digits
   * @returns the new person
   */
  createUser(request: { readonly name: string; readonly role: UserRole; readonly pin: string }): Promise<UserSummary>;

  /**
   * Finds the product that has exactly this barcode.
   *
   * @param code the barcode, as scanned or typed
   * @returns the product, or null if no product has that code
   */
  findProductByCode(code: string): Promise<CatalogProduct | null>;

  /**
   * Finds products by the beginning of the words in their names. Accents and capitals do not matter.
   *
   * @param text what the cashier typed, such as "mart 16"
   * @returns the best matches first, at most 20
   */
  searchProducts(text: string): Promise<readonly CatalogProduct[]>;

  /**
   * Reads how the owner wants the register to look.
   *
   * @returns the saved appearance, or the default one if the owner never changed it
   */
  getAppearance(): Promise<Appearance>;

  /**
   * Saves how the owner wants the register to look.
   *
   * @param appearance the new appearance
   * @returns once it is safely on disk
   */
  saveAppearance(appearance: Appearance): Promise<void>;

  /**
   * Saves a sale as `pending_payment`, before anything is charged (ADR 0010).
   *
   * @param request the products, the quantities, and the total the customer sees
   * @returns the saved sale, or `catalog_changed` if the sale on the screen no longer matches the catalog
   */
  savePendingSale(request: PendingSaleRequest): Promise<SavePendingSaleResult>;

  /**
   * Collects a saved sale with cash and transfers (RF-014, RF-015). The main process checks that the payments add up
   * to the total, records them in one transaction, and only then opens the drawer and prints.
   *
   * @param request the sale and what the customer handed over
   * @returns `completed` with the change, or `payment_refused` with the reason and nothing recorded
   */
  checkoutSale(request: PaymentRequest): Promise<CheckoutSaleResult>;

  /**
   * Prints the ticket of the last completed sale again, marked as a reprint (RF-018). The sale does not change.
   *
   * @returns `printed` with the folio, `no_sales` if there is nothing to print, or `printer_failed` with why
   */
  reprintLastTicket(): Promise<ReprintResult>;

  /**
   * Says the local folio the next card payment gets, so the cashier can type it in the terminal before charging (E1-83).
   * Optional, so a screen without it still charges.
   *
   * @returns the folio, such as `TLAPC10000001`
   */
  peekCardFolio?(): Promise<string>;

  /**
   * Prints the ticket of one completed sale: the answer «Imprimir» to the question after a sale, or a ticket asked for
   * from the history (ADR 0075). Right after the sale it carries the change; a sale that already had its ticket prints
   * one marked as a reprint. The sale does not change; only the audit log records the print.
   *
   * @param saleId the sale
   * @returns `printed` with the folio, `not_found`, or `printer_failed` with why
   */
  printSaleTicket(saleId: string): Promise<PrintTicketResult>;

  /**
   * Reads the sales that were left without being confirmed or cancelled, as after a power cut (RF-017).
   *
   * @returns the sales, oldest first
   */
  listPendingSales(): Promise<readonly PendingSale[]>;

  /**
   * Reads the promotion rules this register keeps, so the screen shows each line with its promotion while the sale is
   * rung up (F3-14, ADR 0144). The main process applies the same rules again when the sale is saved. Optional, so a
   * screen without it sells at the prices of the catalog.
   *
   * @returns the rules with their revisions, or none when they cannot be read
   */
  listPromotionRules?(): Promise<readonly PromotionRuleRecord[]>;

  /**
   * Asks the core to set a use of a coupon aside for the sale on the screen (F3-15, ADR 0153). Without internet, only a
   * coupon of many uses without limits that this register validated online in the last seven days is accepted. Optional,
   * so a screen without it still sells.
   *
   * @param request the code and the customer of the sale
   * @returns `held` with what the coupon adds to the sale, or `refused` with why and a message for the cashier
   */
  claimCoupon?(request: ClaimCouponRequest): Promise<ClaimCouponResult>;

  /**
   * Gives back a coupon the sale on the screen no longer uses, so the core frees its use before it expires.
   *
   * @param redemptionId the use, from `claimCoupon`
   */
  releaseCoupon?(redemptionId: string): Promise<void>;

  /**
   * Confirms that a pending sale was paid, and how. It records the payments but does not open the drawer or print,
   * because the customer already left (ADR 0025).
   *
   * @param request the sale and what the customer paid it with
   * @returns `completed`, or `payment_refused` if what was told does not add up to the total
   */
  confirmPendingSale(request: PaymentRequest): Promise<CheckoutSaleResult>;

  /**
   * Cancels a pending sale that was not paid. The sale is kept, marked as cancelled.
   *
   * @param saleId the sale
   * @returns once it is safely on disk
   */
  cancelPendingSale(saleId: string): Promise<void>;
}
