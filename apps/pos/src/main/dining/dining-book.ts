import type { StatementSync } from 'node:sqlite';

import { lineTotals, quantityOf } from '@pos-saas/money';

import { modifiersE4, selectModifiers, type SaleModifier } from '../../shared/composition';
import { quantityText } from '../../shared/dashboard-format';
import type {
  AddTableLineRequest,
  BusinessSetup,
  DiningOverview,
  DiningRefusal,
  DiningResult,
  KitchenTicketOutcome,
  MergeTablesRequest,
  MoveTableRequest,
  OpenTableRequest,
  PrepareTableChargeRequest,
  PrepareTableChargeResult,
  SendToKitchenResult,
  SetStationPrinterRequest,
  SplitTableLineRequest,
  TableCheckView,
  TableLineRequest,
  TableLineView,
  VoidTableLineRequest,
} from '../../shared/dining';
import type { CatalogProduct } from '../../shared/pos-api';
import type { TableCheckSource } from '../checkout/pending-sales';
import type { PrinterProvider } from '../hardware/printer-provider';
import type { LocalStore } from '../local-store/local-store';
import { localDayOf } from '../reports/period';
import { uuidV7 } from '../uuid-v7';
import { kitchenTicketBytes, type KitchenTicketLine } from './kitchen-ticket';

/** Who is signed in, as the book needs it. */
export interface DiningUser {
  readonly id: string;
  readonly name: string;
  readonly role: 'owner' | 'cashier';
}

/** What the book needs besides the database. */
export interface DiningSupport {
  readonly catalog: { findById(id: string): CatalogProduct | null };
  readonly currentUser: () => DiningUser | null;
  /**
   * The printer of a station: the shared printer this register chose for it, or the ticket printer when it has none.
   *
   * @param sharePath such as `\\localhost\COCINA`, or null
   */
  readonly printerFor: (sharePath: string | null) => PrinterProvider;
  readonly now?: () => Date;
}

/** The station of a product when the business has no stations: its tickets print on the ticket printer. */
const GENERAL_STATION = 'General';

/** A line as the database keeps it. */
interface LineRow {
  id: string;
  order_id: string;
  product_id: string;
  product_name: string;
  quantity_milli: number;
  modifier_option_ids: string;
  note: string | null;
  ticket_id: string | null;
  ticket_number: number | null;
  voided_at: string | null;
  void_reason: string | null;
  charged_sale_id: string | null;
}

interface OrderRow {
  id: string;
  table_id: string;
  table_name: string;
  covers: number;
  status: string;
  opened_at: string;
}

/** A ticket made inside the transaction, to print once it is committed. */
interface TicketToPrint {
  readonly id: string;
  readonly sharePath: string | null;
  readonly outcome: Omit<KitchenTicketOutcome, 'problem'>;
  readonly bytes: Uint8Array;
}

/**
 * The open checks of the tables, kept on this register so they survive a restart and work without internet (F4-19,
 * ADR 0158). A line sent to the kitchen is voided with a reason, never deleted; a charged line and a closed check never
 * change, which the triggers of the local database enforce as well.
 */
export class DiningBook implements TableCheckSource {
  readonly #store: LocalStore;
  readonly #tenantId: string;
  readonly #support: DiningSupport;
  readonly #setupOf: StatementSync;
  readonly #tables: StatementSync;
  readonly #tableById: StatementSync;
  readonly #openOrders: StatementSync;
  readonly #orderById: StatementSync;
  readonly #linesOf: StatementSync;
  readonly #lineById: StatementSync;
  readonly #stations: StatementSync;
  readonly #stationOfProduct: StatementSync;

  /**
   * @param store the open local database
   * @param tenantId the business
   * @param support the catalog, who is signed in, and the printers
   */
  constructor(store: LocalStore, tenantId: string, support: DiningSupport) {
    this.#store = store;
    this.#tenantId = tenantId;
    this.#support = support;
    this.#setupOf = store.prepare('SELECT dining, pharmacy FROM business_setup WHERE tenant_id = ?');
    this.#tables = store.prepare('SELECT id, name, area, seats, grid_x, grid_y FROM dining_table WHERE tenant_id = ? ORDER BY grid_y, grid_x, name');
    this.#tableById = store.prepare('SELECT id, name FROM dining_table WHERE tenant_id = ? AND id = ?');
    this.#openOrders = store.prepare("SELECT id, table_id, table_name, covers, status, opened_at FROM table_order WHERE tenant_id = ? AND status = 'open'");
    this.#orderById = store.prepare('SELECT id, table_id, table_name, covers, status, opened_at FROM table_order WHERE tenant_id = ? AND id = ?');
    // Lines added in the same millisecond, and the piece a split takes out, keep the order they were written in: the id
    // cannot tell them apart, because a UUIDv7 is random within its millisecond.
    this.#linesOf = store.prepare(`
      SELECT l.id, l.order_id, l.product_id, l.product_name, l.quantity_milli, l.modifier_option_ids, l.note, l.ticket_id,
        t.number AS ticket_number, l.voided_at, l.void_reason, l.charged_sale_id
      FROM table_order_line l LEFT JOIN kitchen_ticket t ON t.id = l.ticket_id
      WHERE l.tenant_id = ? AND l.order_id = ? ORDER BY l.added_at, l.rowid
    `);
    this.#lineById = store.prepare(`
      SELECT l.id, l.order_id, l.product_id, l.product_name, l.quantity_milli, l.modifier_option_ids, l.note, l.ticket_id,
        t.number AS ticket_number, l.voided_at, l.void_reason, l.charged_sale_id
      FROM table_order_line l LEFT JOIN kitchen_ticket t ON t.id = l.ticket_id
      WHERE l.tenant_id = ? AND l.id = ?
    `);
    this.#stations = store.prepare(`
      SELECT s.id, s.name, p.share_path FROM kitchen_station s
      LEFT JOIN kitchen_station_printer p ON p.tenant_id = s.tenant_id AND p.station_id = s.id
      WHERE s.tenant_id = ? ORDER BY s.position, s.name
    `);
    this.#stationOfProduct = store.prepare(`
      SELECT s.id, s.name, p.share_path FROM kitchen_station_product sp
      JOIN kitchen_station s ON s.id = sp.station_id AND s.tenant_id = sp.tenant_id
      LEFT JOIN kitchen_station_printer p ON p.tenant_id = s.tenant_id AND p.station_id = s.id
      WHERE sp.tenant_id = ? AND sp.product_id = ?
    `);
  }

  /**
   * Replaces the setup with the one the core sent: the modules, the tables of this branch and the kitchen stations. The
   * open checks keep the name their table had, so a table renamed or removed in the panel never loses a check.
   *
   * @param setup what the core answered
   */
  replaceSetup(setup: BusinessSetup): void {
    this.#store.transaction((connection) => {
      const now = this.#now().toISOString();
      connection
        .prepare(
          `INSERT INTO business_setup (tenant_id, dining, pharmacy, read_at) VALUES (?, ?, ?, ?)
           ON CONFLICT (tenant_id) DO UPDATE SET dining = excluded.dining, pharmacy = excluded.pharmacy, read_at = excluded.read_at`,
        )
        .run(this.#tenantId, setup.modules.dining ? 1 : 0, setup.modules.pharmacy ? 1 : 0, now);
      for (const table of ['dining_table', 'kitchen_station', 'kitchen_station_product']) {
        connection.prepare(`DELETE FROM ${table} WHERE tenant_id = ?`).run(this.#tenantId);
      }
      const insertTable = connection.prepare('INSERT INTO dining_table (id, tenant_id, name, area, seats, grid_x, grid_y) VALUES (?, ?, ?, ?, ?, ?, ?)');
      for (const table of setup.tables) {
        insertTable.run(table.id, this.#tenantId, table.name, table.area, table.seats, table.x, table.y);
      }
      const insertStation = connection.prepare('INSERT INTO kitchen_station (id, tenant_id, name, position) VALUES (?, ?, ?, ?)');
      const insertProduct = connection.prepare('INSERT OR REPLACE INTO kitchen_station_product (tenant_id, product_id, station_id) VALUES (?, ?, ?)');
      setup.stations.forEach((station, index) => {
        insertStation.run(station.id, this.#tenantId, station.name, index + 1);
        for (const productId of station.productIds) {
          insertProduct.run(this.#tenantId, productId, station.id);
        }
      });
    });
  }

  /** @returns whether the owner turned the pharmacy module on (F4-21) */
  pharmacyEnabled(): boolean {
    const row = this.#setupOf.get(this.#tenantId) as unknown as { pharmacy: number } | undefined;
    return row?.pharmacy === 1;
  }

  /** @returns whether the owner turned the restaurant module on */
  enabled(): boolean {
    const row = this.#setupOf.get(this.#tenantId) as unknown as { dining: number } | undefined;
    return row?.dining === 1;
  }

  /** @returns the map of tables with their open checks, and the stations with their printers */
  overview(): DiningOverview {
    const checks = new Map((this.#openOrders.all(this.#tenantId) as unknown as OrderRow[]).map((order) => [order.table_id, order]));
    const tables = (this.#tables.all(this.#tenantId) as unknown as { id: string; name: string; area: string | null; seats: number; grid_x: number; grid_y: number }[]).map(
      (table) => {
        const order = checks.get(table.id);
        return {
          id: table.id,
          name: table.name,
          area: table.area,
          seats: table.seats,
          x: table.grid_x,
          y: table.grid_y,
          check: order === undefined ? null : { id: order.id, covers: order.covers, openedAt: order.opened_at, pendingCents: this.#viewOf(order).pendingCents },
        };
      },
    );
    const stations = (this.#stations.all(this.#tenantId) as unknown as { id: string; name: string; share_path: string | null }[]).map((station) => ({
      id: station.id,
      name: station.name,
      printer: station.share_path,
    }));
    return { enabled: this.enabled(), tables, stations };
  }

  /**
   * @param orderId the check
   * @returns the check with its lines, or null when it does not exist
   */
  check(orderId: string): TableCheckView | null {
    const order = this.#order(orderId);
    return order === null ? null : this.#viewOf(order);
  }

  /**
   * Opens a check on a free table.
   *
   * @param request the table and how many people sit at it
   * @returns the new check, or why not
   */
  open(request: OpenTableRequest): DiningResult {
    const user = this.#user();
    if (!this.enabled()) {
      return refused('disabled');
    }
    const table = this.#tableById.get(this.#tenantId, request.tableId) as unknown as { id: string; name: string } | undefined;
    if (table === undefined) {
      return refused('unknown_table');
    }
    if (this.#openOn(table.id) !== null) {
      return refused('table_busy');
    }
    const id = uuidV7();
    this.#store
      .prepare("INSERT INTO table_order (id, tenant_id, table_id, table_name, covers, status, opened_by, opened_at) VALUES (?, ?, ?, ?, ?, 'open', ?, ?)")
      .run(id, this.#tenantId, table.id, table.name, request.covers, user.id, this.#now().toISOString());
    return { status: 'ok', check: this.check(id) };
  }

  /**
   * Adds a dish to an open check, with its options checked against the groups of the product.
   *
   * @param request the check, the product, the quantity, the options and a note for the kitchen
   * @returns the check, or why not
   */
  addLine(request: AddTableLineRequest): DiningResult {
    const user = this.#user();
    const order = this.#order(request.orderId);
    if (order?.status !== 'open') {
      return refused('check_not_open');
    }
    const product = this.#support.catalog.findById(request.productId);
    if (product === null) {
      return refused('product_not_found');
    }
    if (this.#modifiersOf(product, request.modifierOptionIds) === null) {
      return refused('invalid_options');
    }
    if (!wholeEnough(request.quantityMilli, product)) {
      return refused('invalid_quantity');
    }
    this.#store
      .prepare(
        `INSERT INTO table_order_line (id, tenant_id, order_id, product_id, product_name, quantity_milli, modifier_option_ids, note, added_by, added_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        uuidV7(),
        this.#tenantId,
        order.id,
        product.id,
        product.name,
        request.quantityMilli,
        JSON.stringify(request.modifierOptionIds),
        request.note,
        user.id,
        this.#now().toISOString(),
      );
    return { status: 'ok', check: this.#viewOf(order) };
  }

  /**
   * Takes out a dish that the kitchen has not seen.
   *
   * @param request the check and the line
   * @returns the check, or why not
   */
  removeLine(request: TableLineRequest): DiningResult {
    this.#user();
    const found = this.#openLine(request);
    if ('reason' in found) {
      return refused(found.reason);
    }
    if (found.line.ticket_id !== null) {
      return refused('line_sent');
    }
    this.#store.prepare('DELETE FROM table_order_line WHERE tenant_id = ? AND id = ?').run(this.#tenantId, found.line.id);
    return { status: 'ok', check: this.#viewOf(found.order) };
  }

  /**
   * Cancels a dish the kitchen already has, with a reason, and prints the cancellation for its station.
   *
   * @param request the check, the line and the reason
   * @returns the check, or why not
   */
  async voidLine(request: VoidTableLineRequest): Promise<DiningResult> {
    const user = this.#user();
    const found = this.#openLine(request);
    if ('reason' in found) {
      return refused(found.reason);
    }
    if (found.line.ticket_id === null) {
      return refused('line_not_sent');
    }
    const ticket = this.#store.transaction(() => {
      const now = this.#now().toISOString();
      this.#store
        .prepare('UPDATE table_order_line SET voided_at = ?, voided_by = ?, void_reason = ? WHERE tenant_id = ? AND id = ?')
        .run(now, user.id, request.reason, this.#tenantId, found.line.id);
      return this.#makeTicket(found.order, 'void', [found.line], user, now, request.reason);
    });
    await this.#print([ticket]);
    return { status: 'ok', check: this.#viewOf(found.order) };
  }

  /**
   * Splits a line in two, so part of it can be charged apart; both keep the ticket they went to the kitchen in.
   *
   * @param request the check, the line and the quantity of the new line
   * @returns the check, or why not
   */
  splitLine(request: SplitTableLineRequest): DiningResult {
    const user = this.#user();
    const found = this.#openLine(request);
    if ('reason' in found) {
      return refused(found.reason);
    }
    const { line } = found;
    const product = this.#support.catalog.findById(line.product_id);
    if (request.quantityMilli <= 0 || request.quantityMilli >= line.quantity_milli || (product !== null && !wholeEnough(request.quantityMilli, product))) {
      return refused('invalid_quantity');
    }
    this.#store.transaction(() => {
      this.#store
        .prepare('UPDATE table_order_line SET quantity_milli = ? WHERE tenant_id = ? AND id = ?')
        .run(line.quantity_milli - request.quantityMilli, this.#tenantId, line.id);
      this.#store
        .prepare(
          `INSERT INTO table_order_line (id, tenant_id, order_id, product_id, product_name, quantity_milli, modifier_option_ids, note, added_by, added_at, ticket_id)
           SELECT ?, tenant_id, order_id, product_id, product_name, ?, modifier_option_ids, note, ?, added_at, ticket_id
           FROM table_order_line WHERE tenant_id = ? AND id = ?`,
        )
        .run(uuidV7(), request.quantityMilli, user.id, this.#tenantId, line.id);
    });
    return { status: 'ok', check: this.#viewOf(found.order) };
  }

  /**
   * Sends the new dishes of a check to the kitchen: one ticket per station, numbered for the day, then printed. A ticket
   * that does not print stays made, so the dishes are not sent twice; the waiter sees which one failed.
   *
   * @param orderId the check
   * @returns the tickets and the check, or why not
   */
  async sendToKitchen(orderId: string): Promise<SendToKitchenResult> {
    const user = this.#user();
    const order = this.#order(orderId);
    if (order?.status !== 'open') {
      return refused('check_not_open');
    }
    const pending = this.#lines(order.id).filter((line) => line.ticket_id === null && line.voided_at === null && line.charged_sale_id === null);
    if (pending.length === 0) {
      return refused('nothing_to_send');
    }
    const tickets = this.#store.transaction(() => {
      const now = this.#now().toISOString();
      return [...groupByStation(pending, (productId) => this.#stationOf(productId)).values()].map((group) => {
        const ticket = this.#makeTicket(order, 'order', group, user, now);
        const assign = this.#store.prepare('UPDATE table_order_line SET ticket_id = ? WHERE tenant_id = ? AND id = ?');
        for (const line of group) {
          assign.run(ticket.id, this.#tenantId, line.id);
        }
        return ticket;
      });
    });
    const outcomes = await this.#print(tickets);
    return { status: 'sent', check: this.#viewOf(order), tickets: outcomes };
  }

  /**
   * Moves a check to a free table.
   *
   * @param request the check and the new table
   * @returns the check, or why not
   */
  move(request: MoveTableRequest): DiningResult {
    this.#user();
    const order = this.#order(request.orderId);
    if (order?.status !== 'open') {
      return refused('check_not_open');
    }
    const table = this.#tableById.get(this.#tenantId, request.tableId) as unknown as { id: string; name: string } | undefined;
    if (table === undefined) {
      return refused('unknown_table');
    }
    if (this.#openOn(table.id) !== null) {
      return refused('table_busy');
    }
    this.#store.prepare('UPDATE table_order SET table_id = ?, table_name = ? WHERE tenant_id = ? AND id = ?').run(table.id, table.name, this.#tenantId, order.id);
    return { status: 'ok', check: this.check(order.id) };
  }

  /**
   * Joins two checks: the lines still to charge go to the other check, which keeps its table; the first one ends merged.
   *
   * @param request the check that moves and the one that receives it
   * @returns the check that received the lines, or why not
   */
  merge(request: MergeTablesRequest): DiningResult {
    this.#user();
    const from = this.#order(request.orderId);
    const into = this.#order(request.intoOrderId);
    if (from?.status !== 'open' || into?.status !== 'open' || from.id === into.id) {
      return refused('check_not_open');
    }
    this.#store.transaction(() => {
      this.#store
        .prepare('UPDATE table_order_line SET order_id = ? WHERE tenant_id = ? AND order_id = ? AND charged_sale_id IS NULL')
        .run(into.id, this.#tenantId, from.id);
      this.#store
        .prepare("UPDATE table_order SET status = 'merged', merged_into = ?, closed_at = ? WHERE tenant_id = ? AND id = ?")
        .run(into.id, this.#now().toISOString(), this.#tenantId, from.id);
      this.#store.prepare('UPDATE table_order SET covers = min(99, covers + ?) WHERE tenant_id = ? AND id = ?').run(from.covers, this.#tenantId, into.id);
    });
    return { status: 'ok', check: this.check(into.id) };
  }

  /**
   * Closes a check that has nothing left to charge: cancelled if nothing of it was ever charged, closed otherwise.
   *
   * @param orderId the check
   * @returns no check, or why not
   */
  cancel(orderId: string): DiningResult {
    this.#user();
    const order = this.#order(orderId);
    if (order?.status !== 'open') {
      return refused('check_not_open');
    }
    const lines = this.#lines(order.id);
    if (lines.some((line) => line.voided_at === null && line.charged_sale_id === null)) {
      return refused('check_has_lines');
    }
    const status = lines.some((line) => line.charged_sale_id !== null) ? 'closed' : 'cancelled';
    this.#store.prepare('UPDATE table_order SET status = ?, closed_at = ? WHERE tenant_id = ? AND id = ?').run(status, this.#now().toISOString(), this.#tenantId, order.id);
    return { status: 'ok', check: null };
  }

  /**
   * Gives the sale screen the lines to charge, with the products as the catalog has them today.
   *
   * @param request the check and the lines, or none for every line still to charge
   * @returns the lines, or why not
   */
  prepareCharge(request: PrepareTableChargeRequest): PrepareTableChargeResult {
    this.#user();
    const order = this.#order(request.orderId);
    if (order?.status !== 'open') {
      return refused('check_not_open');
    }
    const open = this.#lines(order.id).filter((line) => line.voided_at === null && line.charged_sale_id === null);
    const wanted = request.lineIds.length === 0 ? open : open.filter((line) => request.lineIds.includes(line.id));
    if (wanted.length === 0 || wanted.length !== (request.lineIds.length === 0 ? open.length : request.lineIds.length)) {
      return refused(wanted.length === 0 ? 'nothing_to_charge' : 'line_not_found');
    }
    const lines = [];
    for (const line of wanted) {
      const product = this.#support.catalog.findById(line.product_id);
      const modifiers = product === null ? null : this.#modifiersOf(product, optionIdsOf(line));
      if (product === null || modifiers === null) {
        return refused('product_not_found');
      }
      lines.push({ product, quantityMilli: line.quantity_milli, modifiers });
    }
    return { status: 'ready', charge: { orderId: order.id, tableName: order.table_name, lineIds: wanted.map((line) => line.id), lines } };
  }

  /** {@inheritDoc TableCheckSource.chargeable} */
  chargeable(orderId: string, lineIds: readonly string[]): ReturnType<TableCheckSource['chargeable']> {
    const order = this.#order(orderId);
    if (order?.status !== 'open') {
      return null;
    }
    const open = new Map(
      this.#lines(order.id)
        .filter((line) => line.voided_at === null && line.charged_sale_id === null)
        .map((line) => [line.id, line]),
    );
    const lines = lineIds.map((lineId) => open.get(lineId));
    if (lines.some((line) => line === undefined)) {
      return null;
    }
    return {
      tableId: order.table_id,
      tableName: order.table_name,
      covers: order.covers,
      lines: (lines as LineRow[]).map((line) => ({ productId: line.product_id, modifierOptionIds: optionIdsOf(line), quantityMilli: line.quantity_milli })),
    };
  }

  /**
   * Chooses the shared printer of a station on this register; only an owner may.
   *
   * @param request the station and the printer, or null for the ticket printer
   * @returns no check, or why not
   * @throws Error if the person signed in is not an owner
   */
  setStationPrinter(request: SetStationPrinterRequest): DiningResult {
    const user = this.#user();
    if (user.role !== 'owner') {
      throw new Error('Only an owner chooses the printers of the kitchen');
    }
    if (request.sharePath === null) {
      this.#store.prepare('DELETE FROM kitchen_station_printer WHERE tenant_id = ? AND station_id = ?').run(this.#tenantId, request.stationId);
    } else {
      this.#store
        .prepare(
          `INSERT INTO kitchen_station_printer (tenant_id, station_id, share_path) VALUES (?, ?, ?)
           ON CONFLICT (tenant_id, station_id) DO UPDATE SET share_path = excluded.share_path`,
        )
        .run(this.#tenantId, request.stationId, request.sharePath);
    }
    return { status: 'ok', check: null };
  }

  #user(): DiningUser {
    const user = this.#support.currentUser();
    if (user === null) {
      throw new Error('The tables need a person signed in');
    }
    return user;
  }

  #now(): Date {
    return this.#support.now?.() ?? new Date();
  }

  #order(orderId: string): OrderRow | null {
    return (this.#orderById.get(this.#tenantId, orderId) as unknown as OrderRow | undefined) ?? null;
  }

  #openOn(tableId: string): OrderRow | null {
    return (this.#openOrders.all(this.#tenantId) as unknown as OrderRow[]).find((order) => order.table_id === tableId) ?? null;
  }

  #lines(orderId: string): LineRow[] {
    return this.#linesOf.all(this.#tenantId, orderId) as unknown as LineRow[];
  }

  #openLine(request: TableLineRequest): { readonly order: OrderRow; readonly line: LineRow } | { readonly reason: DiningRefusal } {
    const order = this.#order(request.orderId);
    if (order?.status !== 'open') {
      return { reason: 'check_not_open' };
    }
    const line = this.#lineById.get(this.#tenantId, request.lineId) as unknown as LineRow | undefined;
    if (line === undefined || line.order_id !== order.id || line.voided_at !== null || line.charged_sale_id !== null) {
      return { reason: 'line_not_found' };
    }
    return { order, line };
  }

  #modifiersOf(product: CatalogProduct, optionIds: readonly string[]): readonly SaleModifier[] | null {
    const groups = product.modifierGroups ?? [];
    if (groups.length === 0) {
      return optionIds.length === 0 ? [] : null;
    }
    const selection = selectModifiers(groups, optionIds);
    return 'problem' in selection ? null : selection.modifiers;
  }

  #stationOf(productId: string): { readonly id: string | null; readonly name: string; readonly sharePath: string | null } {
    type StationRow = { id: string; name: string; share_path: string | null };
    // A product in no station goes to the first one, as the contract says; without stations, to the ticket printer.
    const row =
      (this.#stationOfProduct.get(this.#tenantId, productId) as unknown as StationRow | undefined) ??
      (this.#stations.get(this.#tenantId) as unknown as StationRow | undefined);
    return row === undefined ? { id: null, name: GENERAL_STATION, sharePath: null } : { id: row.id, name: row.name, sharePath: row.share_path };
  }

  #viewOf(order: OrderRow): TableCheckView {
    const lines = this.#lines(order.id).map((line) => this.#lineView(line));
    const pendingCents = lines.filter((line) => !line.voided && !line.charged).reduce((total, line) => total + line.amountCents, 0);
    return { id: order.id, tableId: order.table_id, tableName: order.table_name, covers: order.covers, openedAt: order.opened_at, lines, pendingCents };
  }

  #lineView(line: LineRow): TableLineView {
    const product = this.#support.catalog.findById(line.product_id);
    const modifiers = product === null ? [] : (this.#modifiersOf(product, optionIdsOf(line)) ?? []);
    const unit = product?.unit ?? 'piece';
    const amountCents =
      product === null ? 0 : lineTotals(product.unitPriceE4 + modifiersE4(modifiers), quantityOf(line.quantity_milli, unit), product.taxRate).totalCents;
    return {
      id: line.id,
      productId: line.product_id,
      productName: line.product_name,
      unit,
      quantityMilli: line.quantity_milli,
      modifiers,
      note: line.note,
      ticketNumber: line.ticket_number,
      voided: line.voided_at !== null,
      voidReason: line.void_reason,
      charged: line.charged_sale_id !== null,
      amountCents,
    };
  }

  /** Writes a ticket and returns what to print once the transaction commits. Runs inside a transaction. */
  #makeTicket(order: OrderRow, kind: 'order' | 'void', lines: readonly LineRow[], user: DiningUser, now: string, reason?: string): TicketToPrint {
    const station = this.#stationOf(lines[0]!.product_id);
    const number = this.#nextNumber(now);
    const id = uuidV7();
    this.#store
      .prepare(
        'INSERT INTO kitchen_ticket (id, tenant_id, order_id, station_id, station_name, number, kind, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run(id, this.#tenantId, order.id, station.id, station.name, number, kind, user.id, now);
    if (kind === 'void') {
      const insertVoid = this.#store.prepare('INSERT INTO kitchen_ticket_void (ticket_id, line_id) VALUES (?, ?)');
      for (const line of lines) {
        insertVoid.run(id, line.id);
      }
    }
    const bytes = kitchenTicketBytes({
      kind,
      stationName: station.name,
      number,
      tableName: order.table_name,
      covers: order.covers,
      waiterName: user.name,
      createdAt: now,
      lines: lines.map((line) => this.#ticketLine(line)),
      ...(reason === undefined ? {} : { reason }),
    });
    return { id, sharePath: station.sharePath, outcome: { stationName: station.name, number }, bytes };
  }

  #ticketLine(line: LineRow): KitchenTicketLine {
    const view = this.#lineView(line);
    return {
      quantity: view.unit === 'piece' ? String(view.quantityMilli / 1000) : quantityText(view.quantityMilli, view.unit),
      productName: line.product_name,
      options: view.modifiers.map((modifier) => modifier.optionName),
      note: line.note,
    };
  }

  /** The next number of the day: the tickets start at 1 every local day. */
  #nextNumber(now: string): number {
    const today = localDayOf(Date.parse(now));
    const since = new Date(Date.parse(now) - 36 * 3_600_000).toISOString();
    const recent = this.#store.prepare('SELECT number, created_at FROM kitchen_ticket WHERE tenant_id = ? AND created_at >= ?').all(this.#tenantId, since) as unknown as {
      number: number;
      created_at: string;
    }[];
    return recent.filter((ticket) => localDayOf(Date.parse(ticket.created_at)) === today).reduce((max, ticket) => Math.max(max, ticket.number), 0) + 1;
  }

  async #print(tickets: readonly TicketToPrint[]): Promise<KitchenTicketOutcome[]> {
    const outcomes: KitchenTicketOutcome[] = [];
    for (const ticket of tickets) {
      try {
        await this.#support.printerFor(ticket.sharePath).print(ticket.bytes);
        this.#store.prepare('UPDATE kitchen_ticket SET printed_at = ? WHERE tenant_id = ? AND id = ?').run(this.#now().toISOString(), this.#tenantId, ticket.id);
        outcomes.push({ ...ticket.outcome, problem: null });
      } catch (error) {
        outcomes.push({ ...ticket.outcome, problem: error instanceof Error ? error.message : String(error) });
      }
    }
    return outcomes;
  }
}

function refused(reason: DiningRefusal): { readonly status: 'refused'; readonly reason: DiningRefusal } {
  return { status: 'refused', reason };
}

function optionIdsOf(line: LineRow): string[] {
  const parsed: unknown = JSON.parse(line.modifier_option_ids);
  return Array.isArray(parsed) ? parsed.filter((value): value is string => typeof value === 'string') : [];
}

/** A product sold by the piece is ordered in whole pieces. */
function wholeEnough(quantityMilli: number, product: CatalogProduct): boolean {
  return quantityMilli > 0 && (product.unit !== 'piece' || quantityMilli % 1000 === 0);
}

function groupByStation(
  lines: readonly LineRow[],
  stationOf: (productId: string) => { readonly id: string | null },
): Map<string, LineRow[]> {
  const groups = new Map<string, LineRow[]>();
  for (const line of lines) {
    const key = stationOf(line.product_id).id ?? '';
    groups.set(key, [...(groups.get(key) ?? []), line]);
  }
  return groups;
}
