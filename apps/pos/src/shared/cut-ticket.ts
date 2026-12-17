/**
 * The cut ticket (E1-69, ADR 0099): a paper record of a cash cut, printed on the ticket printer when the cut is made and
 * again from the list of past cuts. Every figure comes from the same reads as the cut and «Resumen» (F11), in cents.
 */

import type { ExpectedCut } from './cash';
import type { CutDetail, CutRevisionKind, ReviseCutRequest, ReviseCutResult } from './cut-revision';

/** What the register does with the cut ticket once a cut is made. */
export const CUT_TICKET_PRINT_POLICIES = ['ask', 'always', 'never'] as const;
export type CutTicketPrintPolicy = (typeof CUT_TICKET_PRINT_POLICIES)[number];

/** The short ticket has the cash and the sales; the full one adds the indicators, the top products, and cost and profit. */
export const CUT_TICKET_VERSIONS = ['short', 'full'] as const;
export type CutTicketVersion = (typeof CUT_TICKET_VERSIONS)[number];

/** How the owner wants the cut ticket. */
export interface CutTicketSettings {
  readonly printPolicy: CutTicketPrintPolicy;
  readonly version: CutTicketVersion;
  /** Whether a cashier's ticket shows cost, profit and margin. Off by default: those are the owner's numbers. */
  readonly cashierSeesProfit: boolean;
}

/** Ask after the cut, the full ticket, and no cost or profit for a cashier. */
export const DEFAULT_CUT_TICKET_SETTINGS: CutTicketSettings = { printPolicy: 'ask', version: 'full', cashierSeesProfit: false };

/**
 * Checks cut ticket settings that came from the screen or from the database.
 *
 * @param value anything
 * @returns whether it holds every setting with an allowed value
 */
export function isCutTicketSettings(value: unknown): value is CutTicketSettings {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const { printPolicy, version, cashierSeesProfit } = value as Record<string, unknown>;
  return (
    (CUT_TICKET_PRINT_POLICIES as readonly unknown[]).includes(printPolicy) &&
    (CUT_TICKET_VERSIONS as readonly unknown[]).includes(version) &&
    typeof cashierSeesProfit === 'boolean'
  );
}

/**
 * Decides what a person sees on the cut ticket.
 *
 * @param settings what the owner chose
 * @param isOwner whether the person printing it is an owner
 * @returns whether the ticket is the full one, and whether it shows cost and profit
 */
export function cutTicketView(settings: CutTicketSettings, isOwner: boolean): { readonly isFull: boolean; readonly showsProfit: boolean } {
  const isFull = settings.version === 'full';
  return { isFull, showsProfit: isFull && (isOwner || settings.cashierSeesProfit) };
}

/** One bill or coin of the count: how many, and what they add up to. */
export interface DenominationLine {
  readonly valueCents: number;
  readonly count: number;
  readonly amountCents: number;
}

/** Money by way of payment. A card typed by hand counts as card. */
export interface MethodTotals {
  readonly cashCents: number;
  readonly cardCents: number;
  readonly transferCents: number;
}

/** How many and how much. */
export interface CountAndAmount {
  readonly count: number;
  readonly amountCents: number;
}

/** Where the cash of the drawer came from and where it went. It adds up to the cash the cut expected. */
export interface CashFlow {
  readonly openingFloatCents: number;
  readonly salesCents: number;
  /** Cash paid on customer accounts (F2-09). */
  readonly accountPaymentsCents: number;
  /** Cash paid into layaways (F2-08). */
  readonly layawayPaymentsCents: number;
  /** Cash put in by hand, the voiding of an expense included. */
  readonly entries: CountAndAmount;
  /** Cash taken out by hand that was not a supplier or an expense: the partial withdrawals. */
  readonly withdrawals: CountAndAmount;
  /** Cash paid to suppliers from the drawer (F2-14). */
  readonly supplierPayments: CountAndAmount;
  /** Expenses paid from the drawer. */
  readonly expenses: CountAndAmount;
  /** Cash given back for returns and cancelled sales. */
  readonly saleRefundsCents: number;
  /** Cash given back for cancelled layaways. */
  readonly layawayRefundsCents: number;
}

/** The sales of the session, as «Resumen» counts them: completed sales, and the returns made in the session. */
export interface CutSales {
  readonly salesCount: number;
  /** Completed sales with VAT. */
  readonly grossCents: number;
  readonly grossSubtotalCents: number;
  readonly grossTaxCents: number;
  readonly returns: CountAndAmount;
  /** Sales minus returns, with VAT. */
  readonly netCents: number;
  readonly netSubtotalCents: number;
  readonly netTaxCents: number;
  /** What the sales were paid with, including on credit and with a layaway that was delivered. */
  readonly byMethod: MethodTotals & { readonly creditCents: number; readonly layawayCents: number };
  readonly averageTicketCents: number;
  readonly lineCount: number;
  /** Pieces sold, in thousandths, of the products sold by the piece. */
  readonly piecesMilli: number;
  /** The first and last folio of the session, or null without sales. */
  readonly firstFolio: string | null;
  readonly lastFolio: string | null;
  readonly largestSaleCents: number;
}

/** What went wrong or was changed at the register in the session. */
export interface CutExceptions {
  /** Sales started and cancelled without being charged. */
  readonly unpaidCancelled: CountAndAmount;
  /** Past sales cancelled whole, refunded in this session. */
  readonly cancelledSales: CountAndAmount;
  /** Sales dropped before being charged. */
  readonly droppedSales: CountAndAmount;
  /** Lines charged at a price that is not the catalog's; the amount is the discount, negative when the price went up. */
  readonly priceOverrides: CountAndAmount;
  /** «Varios» lines, sold without a product of the catalog. */
  readonly miscLines: CountAndAmount;
}

/** Cost and profit, only on the full ticket of somebody allowed to see them. */
export interface CutProfit {
  /** Without VAT. */
  readonly costOfGoodsCents: number;
  /** With the VAT of each product, as «Resumen» shows it first (E1-73, ADR 0103). */
  readonly costOfGoodsWithVatCents: number;
  /** Net sale before VAT minus cost without VAT. */
  readonly grossProfitCents: number;
  /** Net sale with VAT minus cost with VAT (ADR 0103). */
  readonly grossProfitWithVatCents: number;
  /** Margin of the profit with VAT over the net sale with VAT, as «Resumen», in basis points, or null without sales of known cost. */
  readonly marginBp: number | null;
  /** Products sold whose cost is unknown, which leave the profit short. */
  readonly productsWithoutCost: number;
}

/** One of the products that sold the most in the session. */
export interface CutTopProduct {
  readonly name: string;
  readonly quantityMilli: number;
  readonly unit: 'piece' | 'meter' | 'kilogram' | 'liter';
  readonly amountCents: number;
}

/** Everything a cut ticket prints. */
export interface CutReport {
  readonly cutId: string;
  /** The number of the cut in this register, such as `C-000042`. */
  readonly folio: string;
  readonly registerCode: string;
  readonly sessionId: string;
  readonly openedBy: string;
  readonly openedAt: string;
  readonly cutBy: string;
  readonly cutAt: string;
  /** The day the session belongs to. */
  readonly businessDay: string;
  /** True for a supplementary capture of a day that already had its cut (E1-61). */
  readonly isSupplementary: boolean;
  /** The bills and coins that were counted; empty for a cut made before they were kept. */
  readonly denominations: readonly DenominationLine[];
  readonly cash: CashFlow;
  readonly expected: ExpectedCut;
  readonly counted: ExpectedCut;
  readonly reason: string | null;
  /** The cut a supplementary one amends and the day added up, or null. */
  readonly amends: { readonly cutAt: string; readonly cutBy: string; readonly combinedExpected: ExpectedCut; readonly combinedCounted: ExpectedCut } | null;
  readonly sales: CutSales;
  readonly exceptions: CutExceptions;
  /** Sold on credit and collected on accounts, by any way of payment. */
  readonly credit: { readonly soldCents: number; readonly collectedCents: number };
  /** Paid into layaways by any way of payment, and given back. */
  readonly layaways: { readonly paidCents: number; readonly refundedCents: number };
  readonly profit: CutProfit;
  readonly topProducts: readonly CutTopProduct[];
  /** The latest revision of the cut, whose count this report shows, or null when it was never revised (E1-78). */
  readonly revision: CutReportRevision | null;
}

/** How the ticket says that a cut was revised: when, by whom, why, and what the original counted. */
export interface CutReportRevision {
  readonly kind: CutRevisionKind;
  readonly revisedAt: string;
  readonly revisedBy: string;
  readonly reason: string;
  readonly originalCounted: ExpectedCut;
}

/** One past cut of the list. */
export interface CutSummary {
  readonly cutId: string;
  readonly folio: string;
  readonly cutAt: string;
  readonly cutBy: string;
  readonly businessDay: string;
  readonly isSupplementary: boolean;
  readonly cashDifferenceCents: number;
  /** The kind of its latest revision, or null when it stands as it was made (E1-78). */
  readonly revision: CutRevisionKind | null;
  /** True while the owner may still correct it or void it and count again. */
  readonly canRevise: boolean;
}

/** The cut ticket as the screen shows it, line by line at the width of the paper. */
export interface CutTicketPreview {
  readonly lines: readonly string[];
  readonly columns: number;
  readonly isFull: boolean;
  readonly showsProfit: boolean;
}

export type PrintCutTicketResult =
  | { readonly status: 'printed' }
  | { readonly status: 'no_printer' }
  | { readonly status: 'not_found' }
  | { readonly status: 'failed'; readonly message: string };

export type SaveCutTicketPdfResult =
  | { readonly status: 'saved'; readonly path: string }
  | { readonly status: 'cancelled' }
  | { readonly status: 'not_found' }
  | { readonly status: 'failed'; readonly message: string };

export const CUT_TICKET_CHANNELS = {
  getSettings: 'cut-ticket:get-settings',
  saveSettings: 'cut-ticket:save-settings',
  listCuts: 'cut-ticket:list-cuts',
  preview: 'cut-ticket:preview',
  print: 'cut-ticket:print',
  savePdf: 'cut-ticket:save-pdf',
  detail: 'cut-ticket:detail',
  revise: 'cut-ticket:revise',
} as const;

/** The bridge of the cut ticket. */
export interface CutTicketApi {
  /** @returns how the owner wants the cut ticket */
  getSettings(): Promise<CutTicketSettings>;

  /** Saves how the cut ticket prints. Only the owner can. */
  saveSettings(settings: CutTicketSettings): Promise<void>;

  /** @returns the latest cuts, newest first */
  listCuts(): Promise<readonly CutSummary[]>;

  /**
   * Lays out the ticket of a cut as it prints, for the person signed in.
   *
   * @param cutId the cut
   * @returns the lines, or null when there is no such cut
   */
  preview(cutId: string): Promise<CutTicketPreview | null>;

  /** Prints the ticket of a cut on the ticket printer. A second print says «REIMPRESIÓN». */
  print(cutId: string): Promise<PrintCutTicketResult>;

  /** Saves the ticket of a cut as a PDF, to check it or keep it without a printer. */
  savePdf(cutId: string): Promise<SaveCutTicketPdfResult>;

  /**
   * Reads a cut with every version of it (E1-78).
   *
   * @param cutId the cut
   * @returns it, or null when there is no such cut
   */
  detail(cutId: string): Promise<CutDetail | null>;

  /** Corrects a cut, or voids it and counts again. Only an owner, or a cashier with an owner's PIN. */
  revise(request: ReviseCutRequest): Promise<ReviseCutResult>;
}
