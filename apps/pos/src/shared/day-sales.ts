import type { Unit } from '@pos-saas/money';

import type { DashboardRefusal } from './dashboard-api';

/** The ways money can come in for a sale, as «Ventas del día» shows them. A card typed by hand is a card. */
export const DAY_SALE_METHODS = ['cash', 'card', 'transfer', 'account', 'layaway'] as const;
export type DaySaleMethod = (typeof DAY_SALE_METHODS)[number];

/** The names of the ways to pay, as the owner reads them. */
export const DAY_SALE_METHOD_LABELS: Readonly<Record<DaySaleMethod, string>> = {
  cash: 'Efectivo',
  card: 'Tarjeta',
  transfer: 'Transferencia',
  account: 'A crédito',
  layaway: 'Apartado',
};

/** What happened to a charged sale after it was charged. */
export type DaySaleStatus = 'completed' | 'returned' | 'cancelled';

/** Which sales the list is about: one local day, or the cash session that is open now. */
export type DaySalesScope = { readonly kind: 'day'; readonly day: string } | { readonly kind: 'session' };

/** What the screen asks for. */
export interface DaySalesRequest {
  readonly scope: DaySalesScope;
  /** The PIN of an owner, when a cashier wants more than the sales of their own shift (ADR 0047). */
  readonly ownerPin?: string;
}

/** One line of a sale, as the ticket printed it. */
export interface DaySaleLine {
  readonly name: string;
  readonly unit: Unit;
  readonly quantityMilli: number;
  readonly totalCents: number;
  /** How much of it came back, in any return. */
  readonly returnedMilli: number;
}

/** What one way of payment brought in for a sale. */
export interface DaySalePayment {
  readonly method: DaySaleMethod;
  readonly amountCents: number;
}

/** One charged sale of the list, with its ticket. */
export interface DaySale {
  readonly saleId: string;
  /** The folio of the ticket, such as `T1-000012`. */
  readonly folio: string;
  /** The moment it counts in: the day it was captured for (E1-60), or else when it was charged. ISO 8601 UTC. */
  readonly countedAt: string;
  /** When it was really charged, in ISO 8601 UTC. */
  readonly chargedAt: string;
  /** The past day it was captured for, as `YYYY-MM-DD`, or null for a sale of its own day. */
  readonly backdatedTo: string | null;
  /** The business day it counted on before it was moved to this one (E1-74, ADR 0104), or null when it was never moved. */
  readonly movedFrom: string | null;
  readonly cashierName: string | null;
  readonly customerName: string | null;
  readonly payments: readonly DaySalePayment[];
  readonly lines: readonly DaySaleLine[];
  readonly totalCents: number;
  /** Everything given back of it until now, by any return or by its cancellation. */
  readonly refundedCents: number;
  readonly status: DaySaleStatus;
  /** Part or all of it was charged to the customer's account. */
  readonly onCredit: boolean;
  /** It counts in the totals of the list: false for a sale cancelled before the end of the day or the session (ADR 0100). */
  readonly counts: boolean;
  readonly ticketPrinted: boolean;
}

/** The money of one way of payment in the list: what came in, what went back, and what is left. */
export interface DaySalesMethodTotal {
  readonly method: DaySaleMethod;
  readonly salesCents: number;
  readonly refundsCents: number;
  readonly netCents: number;
}

/** The totals of the list, worked out like «Resumen» and like the cash cut. */
export interface DaySalesTotals {
  /** The sales that count: every sale of the list but those cancelled inside it. */
  readonly salesCount: number;
  readonly salesCents: number;
  readonly cancelledCount: number;
  readonly cancelledCents: number;
  /** Returns made inside the window, of sales that count, including returns of sales of earlier days. */
  readonly returnsCount: number;
  readonly returnsCents: number;
  /** What was sold less what was given back: the same net sale as «Resumen» for the same day. */
  readonly netCents: number;
  readonly byMethod: readonly DaySalesMethodTotal[];
}

/** The sales of a day or of the open session, newest first, with their totals. */
export interface DaySalesList {
  readonly scope: 'business' | 'shift';
  /** The day of the list as `YYYY-MM-DD`, or null for the open session. */
  readonly day: string | null;
  /** When the session of the list opened, for the open session; null for a day or when no session is open. */
  readonly sessionOpenedAt: string | null;
  readonly sales: readonly DaySale[];
  readonly totals: DaySalesTotals;
}

export type DaySalesResult = { readonly status: 'ok'; readonly list: DaySalesList } | DashboardRefusal;

/** The IPC channels of the list. */
export const DAY_SALES_CHANNELS = {
  getDaySales: 'dashboard:day-sales',
  exportDaySales: 'dashboard:export-day-sales',
} as const;

/** How the screen shows the state of a sale. */
export function daySaleStatusLabel(sale: Pick<DaySale, 'status'>): string {
  switch (sale.status) {
    case 'cancelled':
      return 'Cancelada';
    case 'returned':
      return 'Con devolución';
    case 'completed':
      return 'Completada';
  }
}
