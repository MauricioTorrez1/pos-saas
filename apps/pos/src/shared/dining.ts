import type { Unit } from '@pos-saas/money';

import type { SaleModifier } from './composition';
import type { CatalogProduct } from './pos-api';

/** The longest note a waiter may write for the kitchen, such as «sin cebolla». */
export const MAX_LINE_NOTE_LENGTH = 120;

/** The longest reason for voiding a line that was already sent to the kitchen. */
export const MAX_VOID_REASON_LENGTH = 120;

/** The most covers (people) a check may have. */
export const MAX_COVERS = 99;

/** The columns and rows of the grid where the owner places the tables. */
export const TABLE_GRID = { columns: 12, rows: 8 } as const;

/** A line of the open check of a table. */
export interface TableLineView {
  readonly id: string;
  readonly productId: string;
  readonly productName: string;
  readonly unit: Unit;
  readonly quantityMilli: number;
  /** The options chosen, with their names, for the screen and the kitchen ticket. */
  readonly modifiers: readonly SaleModifier[];
  readonly note: string | null;
  /** The number of the kitchen ticket it went in, or null while it has not been sent. */
  readonly ticketNumber: number | null;
  readonly voided: boolean;
  readonly voidReason: string | null;
  /** True once a completed sale charged it. */
  readonly charged: boolean;
  /** What it costs at today's prices, in cents; the sale prices it again when it is charged. */
  readonly amountCents: number;
}

/** The open check of a table. */
export interface TableCheckView {
  readonly id: string;
  readonly tableId: string;
  readonly tableName: string;
  readonly covers: number;
  readonly openedAt: string;
  readonly lines: readonly TableLineView[];
  /** What is left to charge, in cents: the lines neither voided nor charged. */
  readonly pendingCents: number;
}

/** A table of the map, with its open check if it has one. */
export interface DiningTableView {
  readonly id: string;
  readonly name: string;
  readonly area: string | null;
  readonly seats: number;
  readonly x: number;
  readonly y: number;
  readonly check: { readonly id: string; readonly covers: number; readonly openedAt: string; readonly pendingCents: number } | null;
}

/** A station of the kitchen, such as «Cocina» or «Barra», and the shared printer of this register for it. */
export interface KitchenStationView {
  readonly id: string;
  readonly name: string;
  /** Such as `\\localhost\COCINA`, or null to print on the ticket printer. */
  readonly printer: string | null;
}

/** What the screen «Mesas» shows. */
export interface DiningOverview {
  /** Whether the owner turned the restaurant module on. Without it the screen is not offered. */
  readonly enabled: boolean;
  readonly tables: readonly DiningTableView[];
  readonly stations: readonly KitchenStationView[];
}

/** What the setup the core sends holds, as the register keeps it (ADR 0157). */
export interface BusinessSetup {
  readonly modules: { readonly dining: boolean; readonly pharmacy: boolean };
  readonly tables: readonly { readonly id: string; readonly name: string; readonly area: string | null; readonly seats: number; readonly x: number; readonly y: number }[];
  readonly stations: readonly { readonly id: string; readonly name: string; readonly productIds: readonly string[] }[];
}

/** A kitchen ticket that was made, and whether it reached its printer. */
export interface KitchenTicketOutcome {
  readonly stationName: string;
  readonly number: number;
  /** Null when it printed; otherwise what the printer said, so the waiter can reprint it. */
  readonly problem: string | null;
}

export interface OpenTableRequest {
  readonly tableId: string;
  readonly covers: number;
}

export interface AddTableLineRequest {
  readonly orderId: string;
  readonly productId: string;
  readonly quantityMilli: number;
  readonly modifierOptionIds: readonly string[];
  readonly note: string | null;
}

export interface TableLineRequest {
  readonly orderId: string;
  readonly lineId: string;
}

export interface VoidTableLineRequest extends TableLineRequest {
  readonly reason: string;
}

export interface SplitTableLineRequest extends TableLineRequest {
  /** What goes to the new line; the rest stays. */
  readonly quantityMilli: number;
}

export interface MoveTableRequest {
  readonly orderId: string;
  readonly tableId: string;
}

export interface MergeTablesRequest {
  /** The check whose lines move. */
  readonly orderId: string;
  /** The check that receives them. */
  readonly intoOrderId: string;
}

export interface PrepareTableChargeRequest {
  readonly orderId: string;
  /** The lines to charge; every open line when empty. */
  readonly lineIds: readonly string[];
}

export interface SetStationPrinterRequest {
  readonly stationId: string;
  /** The shared printer, or null to use the ticket printer. */
  readonly sharePath: string | null;
}

/** A line of the check going onto the sale screen. */
export interface TableSaleLine {
  readonly product: CatalogProduct;
  readonly quantityMilli: number;
  readonly modifiers: readonly SaleModifier[];
}

/** What the sale screen needs to charge part of a check. */
export interface TableCharge {
  readonly orderId: string;
  readonly tableName: string;
  readonly lineIds: readonly string[];
  readonly lines: readonly TableSaleLine[];
}

/** Why the check could not be changed. */
export type DiningRefusal =
  | 'disabled'
  | 'unknown_table'
  | 'table_busy'
  | 'check_not_open'
  | 'line_not_found'
  | 'line_sent'
  | 'line_not_sent'
  | 'product_not_found'
  | 'invalid_options'
  | 'invalid_quantity'
  | 'nothing_to_send'
  | 'nothing_to_charge'
  | 'check_has_lines';

/** How a change of a check ended. */
export type DiningResult =
  | { readonly status: 'ok'; readonly check: TableCheckView | null }
  | { readonly status: 'refused'; readonly reason: DiningRefusal };

/** How sending to the kitchen ended. */
export type SendToKitchenResult =
  | { readonly status: 'sent'; readonly check: TableCheckView; readonly tickets: readonly KitchenTicketOutcome[] }
  | { readonly status: 'refused'; readonly reason: DiningRefusal };

/** How preparing the charge ended. */
export type PrepareTableChargeResult = { readonly status: 'ready'; readonly charge: TableCharge } | { readonly status: 'refused'; readonly reason: DiningRefusal };

/** What each refusal says to the waiter. */
export const DINING_REFUSAL_MESSAGES: Readonly<Record<DiningRefusal, string>> = {
  disabled: 'El módulo de restaurante está apagado.',
  unknown_table: 'Esa mesa ya no existe.',
  table_busy: 'Esa mesa ya tiene una cuenta abierta.',
  check_not_open: 'La cuenta ya no está abierta.',
  line_not_found: 'Ese platillo ya no está en la cuenta.',
  line_sent: 'Ese platillo ya se mandó a cocina: cancélalo con un motivo.',
  line_not_sent: 'Ese platillo no se ha mandado a cocina: quítalo sin motivo.',
  product_not_found: 'Ese producto ya no está en el catálogo.',
  invalid_options: 'Las opciones elegidas no son válidas para ese producto.',
  invalid_quantity: 'Esa cantidad no se puede dividir así.',
  nothing_to_send: 'No hay platillos nuevos para mandar a cocina.',
  nothing_to_charge: 'No hay nada pendiente de cobrar.',
  check_has_lines: 'La cuenta tiene platillos: cóbralos o cancélalos primero.',
};

/** The channels of the screen «Mesas». */
export const DINING_CHANNELS = {
  overview: 'dining:overview',
  check: 'dining:check',
  open: 'dining:open',
  addLine: 'dining:add-line',
  removeLine: 'dining:remove-line',
  voidLine: 'dining:void-line',
  splitLine: 'dining:split-line',
  sendToKitchen: 'dining:send-to-kitchen',
  move: 'dining:move',
  merge: 'dining:merge',
  cancel: 'dining:cancel',
  prepareCharge: 'dining:prepare-charge',
  setStationPrinter: 'dining:set-station-printer',
  pharmacyEnabled: 'dining:pharmacy-enabled',
} as const;

/** What the window can ask about tables and kitchen tickets (F4-19, ADR 0157). */
export interface DiningApi {
  overview(): Promise<DiningOverview>;
  check(orderId: string): Promise<TableCheckView | null>;
  open(request: OpenTableRequest): Promise<DiningResult>;
  addLine(request: AddTableLineRequest): Promise<DiningResult>;
  /** Takes out a line that was not sent to the kitchen. */
  removeLine(request: TableLineRequest): Promise<DiningResult>;
  /** Cancels a line that was sent, and prints the cancellation for its station. */
  voidLine(request: VoidTableLineRequest): Promise<DiningResult>;
  splitLine(request: SplitTableLineRequest): Promise<DiningResult>;
  sendToKitchen(orderId: string): Promise<SendToKitchenResult>;
  move(request: MoveTableRequest): Promise<DiningResult>;
  merge(request: MergeTablesRequest): Promise<DiningResult>;
  /** Cancels a check with nothing on it but voided lines. */
  cancel(orderId: string): Promise<DiningResult>;
  prepareCharge(request: PrepareTableChargeRequest): Promise<PrepareTableChargeResult>;
  /** Only an owner chooses where each station prints. */
  setStationPrinter(request: SetStationPrinterRequest): Promise<DiningResult>;
  /** Whether the owner turned the pharmacy module on (F4-21). */
  pharmacyEnabled(): Promise<boolean>;
}
