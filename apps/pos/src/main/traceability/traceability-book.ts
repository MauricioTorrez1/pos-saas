import type { StatementSync } from 'node:sqlite';

import type { Unit } from '@pos-saas/money';

import type { PrescriptionRule } from '../../shared/prescription';
import {
  allocateFefo,
  daysUntil,
  isCalendarDay,
  MAX_LOT_CODE_LENGTH,
  MAX_SERIAL_LENGTH,
  MAX_TRACE_ENTRIES,
  NEAR_EXPIRY_DAYS,
  normalizeLotCode,
  normalizeSerial,
  sortByExpiry,
  type ExpiryAlert,
  type LotBalance,
  type LotEntry,
  type LotTake,
  type ProductControls,
  type RegisterControlledStockRequest,
  type RegisterControlledStockResult,
  type SerialCheck,
  type SerialEvent,
  type SerialTrace,
  type SetProductControlsRequest,
  type SetProductControlsResult,
  type StockTracking,
  type WriteOffLotRequest,
  type WriteOffLotResult,
} from '../../shared/traceability';
import type { AuditLog } from '../audit/audit-log';
import type { AuthService } from '../auth/auth-service';
import { isRefusal, type OwnerGate } from '../auth/owner-gate';
import { INSERT_STOCK_MOVEMENT_SQL, postWith } from '../inventory/stock-store';
import type { LocalStore } from '../local-store/local-store';
import { localDayOf } from '../reports/period';
import { SyncOutbox } from '../sync/sync-outbox';
import { uuidV7 } from '../uuid-v7';

/** What a line of a sale, a receipt or a return did to the lots and the serials, as it travels to the core. */
export interface LineTrace {
  readonly lots: readonly LotTake[];
  readonly serials: readonly string[];
}

/** What the cashier chose for a line before it is paid. */
export interface LineChoice {
  readonly serialNumbers?: readonly string[];
  readonly lotId?: string;
}

/** A choice that cannot be kept, so the sale is not saved. */
export type LineChoiceProblem =
  | { readonly status: 'serial_required'; readonly productName: string }
  | { readonly status: 'serial_unavailable'; readonly serialNumber: string }
  | { readonly status: 'lot_not_found' };

/** The flags of one product, as the sale needs them. */
export interface ProductFlags {
  readonly tracking: StockTracking;
  readonly ageRestricted: boolean;
}

interface ProductRow {
  readonly id: string;
  readonly name: string;
  readonly base_unit: Unit;
  readonly stock_tracking: StockTracking;
  readonly age_restricted: number;
  readonly prescription: PrescriptionRule;
}

interface LotRow {
  readonly id: string;
  readonly code: string;
  readonly expires_on: string | null;
  readonly quantity_milli: number;
}

interface SerialRow {
  readonly id: string;
  readonly product_id: string;
  readonly serial_number: string;
  readonly last_kind: string | null;
}

interface AlertRow extends Omit<LotRow, 'quantity_milli'> {
  readonly left_milli: number;
  readonly product_id: string;
  readonly product_name: string;
  readonly base_unit: Unit;
}

/** A movement of a lot made by another register of the branch, as the branch feed brings it (ADR 0151). */
export interface CoreLotMovement {
  readonly lotId: string;
  readonly productId: string;
  readonly code: string;
  readonly expiresOn: string | null;
  readonly kind: 'receipt' | 'registration' | 'sale' | 'return' | 'write_off' | 'transfer_out' | 'transfer_in';
  readonly quantityMilli: number;
  readonly source: string;
  readonly sourceId: string;
  readonly occurredAt: string;
}

/** A movement of a serial made by another register of the branch (ADR 0151). */
export interface CoreSerialMovement {
  readonly serialId: string;
  readonly productId: string;
  readonly serialNumber: string;
  readonly kind: 'receipt' | 'registration' | 'sale' | 'return' | 'transfer_out' | 'transfer_in';
  readonly source: string;
  readonly sourceId: string;
  readonly occurredAt: string;
}

/** What the book needs from the rest of the register. */
export interface TraceabilityDependencies {
  readonly auth: Pick<AuthService, 'currentUser'>;
  readonly audit: Pick<AuditLog, 'record'>;
  readonly gate: Pick<OwnerGate, 'authorize'>;
}

/**
 * The controlled products of one business (F4-16, F4-17, F4-20, ADR 0148): the lots with their expiry, the serial numbers,
 * and which products ask for the age of the buyer. The lots and the serials are ledgers of their own: nothing is edited or
 * deleted, and what is left of a lot is the sum of its movements. Every product that is not followed works as before.
 */
export class TraceabilityBook {
  readonly #store: LocalStore;
  readonly #tenantId: string;
  readonly #deps: TraceabilityDependencies | null;
  readonly #outbox: SyncOutbox;
  readonly #product: StatementSync;
  readonly #setFlags: StatementSync;
  readonly #stockOf: StatementSync;
  readonly #lotsOf: StatementSync;
  readonly #lotById: StatementSync;
  readonly #lotByCode: StatementSync;
  readonly #insertLot: StatementSync;
  readonly #insertLotMovement: StatementSync;
  readonly #lotTotalOf: StatementSync;
  readonly #serialByNumber: StatementSync;
  readonly #serialsInStock: StatementSync;
  readonly #serialCount: StatementSync;
  readonly #insertSerial: StatementSync;
  readonly #insertSerialMovement: StatementSync;
  readonly #insertChoice: StatementSync;
  readonly #choicesOf: StatementSync;
  readonly #linesOf: StatementSync;
  readonly #lotMovementsOf: StatementSync;
  readonly #serialMovementsOf: StatementSync;
  readonly #insertAgeCheck: StatementSync;
  readonly #ageCheckOf: StatementSync;
  readonly #alerts: StatementSync;
  readonly #serialEvents: StatementSync;
  readonly #insertStock: StatementSync;
  readonly #returnedByLot: StatementSync;

  /**
   * @param store the open local database
   * @param tenantId the business
   * @param deps who is signed in, the audit log and the approval of an owner; without them the book only serves the sale
   */
  constructor(store: LocalStore, tenantId: string, deps: TraceabilityDependencies | null = null) {
    this.#store = store;
    this.#tenantId = tenantId;
    this.#deps = deps;
    this.#outbox = new SyncOutbox(store, tenantId);
    this.#product = store.prepare('SELECT id, name, base_unit, stock_tracking, age_restricted, prescription FROM product WHERE tenant_id = ? AND id = ?');
    this.#setFlags = store.prepare('UPDATE product SET stock_tracking = ?, age_restricted = ?, prescription = ? WHERE tenant_id = ? AND id = ?');
    this.#stockOf = store.prepare('SELECT coalesce(sum(quantity_milli), 0) AS total FROM stock_movement WHERE tenant_id = ? AND product_id = ?');
    const lotBalance = `
      SELECT stock_lot.id, stock_lot.code, stock_lot.expires_on, coalesce(sum(stock_lot_movement.quantity_milli), 0) AS quantity_milli
      FROM stock_lot LEFT JOIN stock_lot_movement ON stock_lot_movement.lot_id = stock_lot.id AND stock_lot_movement.tenant_id = stock_lot.tenant_id
    `;
    this.#lotsOf = store.prepare(`${lotBalance} WHERE stock_lot.tenant_id = ? AND stock_lot.product_id = ? GROUP BY stock_lot.id`);
    this.#lotById = store.prepare(`
      SELECT stock_lot.product_id, stock_lot.id, stock_lot.code, stock_lot.expires_on,
        (SELECT coalesce(sum(quantity_milli), 0) FROM stock_lot_movement WHERE lot_id = stock_lot.id) AS quantity_milli
      FROM stock_lot WHERE stock_lot.tenant_id = ? AND stock_lot.id = ?
    `);
    this.#lotByCode = store.prepare('SELECT id, code, expires_on FROM stock_lot WHERE tenant_id = ? AND product_id = ? AND code = ?');
    this.#insertLot = store.prepare('INSERT INTO stock_lot (id, tenant_id, product_id, code, expires_on, created_at) VALUES (?, ?, ?, ?, ?, ?)');
    this.#insertLotMovement = store.prepare(`
      INSERT INTO stock_lot_movement (id, tenant_id, lot_id, product_id, kind, quantity_milli, source, source_id, occurred_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (tenant_id, source, source_id, lot_id) DO NOTHING
    `);
    this.#lotTotalOf = store.prepare('SELECT coalesce(sum(quantity_milli), 0) AS total FROM stock_lot_movement WHERE tenant_id = ? AND product_id = ?');
    const lastKind = '(SELECT kind FROM serial_movement WHERE serial_movement.serial_id = product_serial.id ORDER BY occurred_at DESC, rowid DESC LIMIT 1)';
    this.#serialByNumber = store.prepare(`SELECT id, product_id, serial_number, ${lastKind} AS last_kind FROM product_serial WHERE tenant_id = ? AND serial_number = ?`);
    this.#serialsInStock = store.prepare(`
      SELECT serial_number FROM product_serial WHERE tenant_id = ? AND product_id = ? AND coalesce(${lastKind}, 'receipt') NOT IN ('sale', 'transfer_out')
      ORDER BY serial_number
    `);
    this.#serialCount = store.prepare(`SELECT count(*) AS total FROM product_serial WHERE tenant_id = ? AND product_id = ? AND coalesce(${lastKind}, 'receipt') NOT IN ('sale', 'transfer_out')`);
    this.#insertSerial = store.prepare('INSERT INTO product_serial (id, tenant_id, product_id, serial_number, created_at) VALUES (?, ?, ?, ?, ?)');
    this.#insertSerialMovement = store.prepare(`
      INSERT INTO serial_movement (id, tenant_id, serial_id, kind, source, source_id, occurred_at) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (tenant_id, source, source_id, serial_id) DO NOTHING
    `);
    this.#insertChoice = store.prepare('INSERT INTO sale_line_choice (sale_line_id, position, tenant_id, sale_id, serial_number, lot_id) VALUES (?, ?, ?, ?, ?, ?)');
    this.#choicesOf = store.prepare('SELECT serial_number, lot_id FROM sale_line_choice WHERE tenant_id = ? AND sale_line_id = ? ORDER BY position');
    this.#linesOf = store.prepare('SELECT id, product_id, quantity_milli FROM sale_line WHERE tenant_id = ? AND sale_id = ? ORDER BY line_number');
    this.#lotMovementsOf = store.prepare(`
      SELECT stock_lot.id, stock_lot.code, stock_lot.expires_on, stock_lot_movement.quantity_milli
      FROM stock_lot_movement JOIN stock_lot ON stock_lot.id = stock_lot_movement.lot_id
      WHERE stock_lot_movement.tenant_id = ? AND stock_lot_movement.source = ? AND stock_lot_movement.source_id = ?
      ORDER BY stock_lot_movement.rowid
    `);
    this.#serialMovementsOf = store.prepare(`
      SELECT product_serial.serial_number FROM serial_movement JOIN product_serial ON product_serial.id = serial_movement.serial_id
      WHERE serial_movement.tenant_id = ? AND serial_movement.source = ? AND serial_movement.source_id = ? ORDER BY serial_movement.rowid
    `);
    this.#insertAgeCheck = store.prepare('INSERT OR IGNORE INTO sale_age_check (sale_id, tenant_id, confirmed_by, confirmed_at) VALUES (?, ?, ?, ?)');
    this.#ageCheckOf = store.prepare('SELECT confirmed_by, confirmed_at FROM sale_age_check WHERE tenant_id = ? AND sale_id = ?');
    this.#alerts = store.prepare(`
      SELECT stock_lot.id, stock_lot.code, stock_lot.expires_on, stock_lot.product_id, product.name AS product_name, product.base_unit,
        coalesce(sum(stock_lot_movement.quantity_milli), 0) AS left_milli
      FROM stock_lot
      JOIN product ON product.id = stock_lot.product_id AND product.tenant_id = stock_lot.tenant_id
      LEFT JOIN stock_lot_movement ON stock_lot_movement.lot_id = stock_lot.id
      WHERE stock_lot.tenant_id = ? AND stock_lot.expires_on IS NOT NULL AND stock_lot.expires_on <= ? AND product.stock_tracking = 'lot'
      GROUP BY stock_lot.id HAVING left_milli > 0
      ORDER BY stock_lot.expires_on, product.name
    `);
    this.#serialEvents = store.prepare(`
      SELECT serial_movement.kind, serial_movement.occurred_at, serial_movement.source, serial_movement.source_id,
        coalesce(line_sale.id, return_sale.id) AS sale_id, coalesce(line_sale.folio, return_sale.folio) AS sale_folio
      FROM serial_movement
      LEFT JOIN sale_line ON serial_movement.source = 'sale_line' AND sale_line.id = serial_movement.source_id
      LEFT JOIN sale AS line_sale ON line_sale.id = sale_line.sale_id
      LEFT JOIN sale_return_line ON serial_movement.source = 'return_line' AND sale_return_line.id = serial_movement.source_id
      LEFT JOIN sale_line AS returned_line ON returned_line.id = sale_return_line.sale_line_id
      LEFT JOIN sale AS return_sale ON return_sale.id = returned_line.sale_id
      WHERE serial_movement.tenant_id = ? AND serial_movement.serial_id = ?
      ORDER BY serial_movement.occurred_at, serial_movement.rowid
    `);
    this.#insertStock = store.prepare(INSERT_STOCK_MOVEMENT_SQL);
    this.#returnedByLot = store.prepare(`
      SELECT lot_id, sum(quantity_milli) AS total FROM stock_lot_movement
      WHERE tenant_id = ? AND source = 'return_line' AND source_id IN (SELECT id FROM sale_return_line WHERE sale_line_id = ?) GROUP BY lot_id
    `);
  }

  /**
   * Reads how a product is followed, for the sale and the receipt.
   *
   * @param productId the product
   * @returns its flags, or those of a plain product when it does not exist
   */
  flagsOf(productId: string): ProductFlags {
    const row = this.#product.get(this.#tenantId, productId) as unknown as ProductRow | undefined;
    return { tracking: row?.stock_tracking ?? 'none', ageRestricted: row?.age_restricted === 1 };
  }

  /**
   * Reads how a product is followed and what of its stock is in lots or serials.
   *
   * @param productId the product
   * @returns the controls, or null if the product does not exist
   */
  controlsOf(productId: string): ProductControls | null {
    const row = this.#product.get(this.#tenantId, productId) as unknown as ProductRow | undefined;
    if (row === undefined) {
      return null;
    }
    const stockMilli = (this.#stockOf.get(this.#tenantId, productId) as unknown as { total: number }).total;
    const lots = row.stock_tracking === 'lot' ? this.lotsOf(productId) : [];
    const serialsInStock = row.stock_tracking === 'serial' ? (this.#serialsInStock.all(this.#tenantId, productId) as unknown as { serial_number: string }[]).map((serial) => serial.serial_number) : [];
    const tracked = row.stock_tracking === 'lot' ? lots.reduce((sum, lot) => sum + lot.quantityMilli, 0) : serialsInStock.length * 1000;
    return {
      productId,
      productName: row.name,
      unit: row.base_unit,
      tracking: row.stock_tracking,
      ageRestricted: row.age_restricted === 1,
      prescription: row.prescription,
      stockMilli,
      lots,
      serialsInStock,
      untrackedMilli: row.stock_tracking === 'none' ? 0 : Math.max(0, stockMilli - tracked),
    };
  }

  /**
   * Lists the lots of a product with something left, in the order FEFO takes them.
   *
   * @param productId the product
   * @returns the lots, earliest expiry first
   */
  lotsOf(productId: string): LotBalance[] {
    const rows = this.#lotsOf.all(this.#tenantId, productId) as unknown as LotRow[];
    return sortByExpiry(rows.filter((row) => row.quantity_milli > 0).map(toLotBalance));
  }

  /**
   * Sets how a product is followed and whether it asks for the age of the buyer. The owner does it, or a cashier with the PIN
   * of an owner; it is audited and sent as `product.controls_set` in the same transaction. Lots and serials already
   * recorded are kept when the tracking changes, because the ledgers are never edited.
   *
   * @param request the product, the new controls and the PIN of an owner for a cashier
   * @returns the controls as they are now, or why nothing changed
   * @throws Error if nobody is signed in
   */
  setControls(request: SetProductControlsRequest): SetProductControlsResult {
    const { user, deps } = this.#signedIn();
    const row = this.#product.get(this.#tenantId, request.productId) as unknown as ProductRow | undefined;
    if (row === undefined) {
      return { status: 'product_not_found' };
    }
    if (request.tracking === 'serial' && row.base_unit !== 'piece') {
      return { status: 'serial_needs_pieces' };
    }
    const approval = deps.gate.authorize({
      user,
      ownerPin: request.ownerPin,
      deniedAction: 'product.controls_denied',
      entity: 'product',
      entityId: row.id,
      deniedDetail: `tried to follow ${row.name} by ${request.tracking}, age restricted ${String(request.ageRestricted)}`,
    });
    if (isRefusal(approval)) {
      return approval;
    }
    // Absent, the product keeps the rule it has (F4-21, ADR 0157).
    const prescription = request.prescription ?? row.prescription;
    this.#store.transaction(() => {
      const now = new Date().toISOString();
      this.#setFlags.run(request.tracking, request.ageRestricted ? 1 : 0, prescription, this.#tenantId, row.id);
      deps.audit.record({
        userId: user.id,
        action: 'product.controls_set',
        entity: 'product',
        entityId: row.id,
        detail: `${row.name}: tracking ${row.stock_tracking} -> ${request.tracking}, age restricted ${String(row.age_restricted === 1)} -> ${String(request.ageRestricted)}, prescription ${row.prescription} -> ${prescription}; approved by ${approval.ownerId}`,
      });
      this.#outbox.enqueue(
        'product.controls_set',
        { changeId: uuidV7(), productId: row.id, tracking: request.tracking, ageRestricted: request.ageRestricted,
          // Only a product that asks or asked for the prescription sends it, so a core that predates F4-21 reads the rest as before.
          ...(prescription === 'none' && row.prescription === 'none' ? {} : { prescription }),
          changedBy: user.id, authorizedBy: approval.ownerId },
        now,
      );
    });
    return { status: 'saved', controls: this.controlsOf(row.id)! };
  }

  /**
   * Puts stock that is already on the shelf into lots or serials, when a product starts being followed. The stock of the
   * product does not move: only the ledger of its lots or serials does. It is sent as `controlled_stock.registered`.
   *
   * @param request the product, its lots or its serials and the PIN of an owner for a cashier
   * @returns the controls as they are now, or why nothing was written
   * @throws Error if nobody is signed in
   * @throws RangeError if a lot, a date, a quantity or a serial is not valid
   */
  registerStock(request: RegisterControlledStockRequest): RegisterControlledStockResult {
    const { user, deps } = this.#signedIn();
    const controls = this.controlsOf(request.productId);
    if (controls === null) {
      return { status: 'product_not_found' };
    }
    const lots = request.lots ?? [];
    const serials = (request.serials ?? []).map(normalizeSerial);
    if ((controls.tracking === 'lot' && (lots.length === 0 || serials.length > 0)) || (controls.tracking === 'serial' && (serials.length === 0 || lots.length > 0)) || controls.tracking === 'none') {
      return { status: 'not_controlled' };
    }
    const entries = lots.map(checkLotEntry);
    serials.forEach(checkSerialText);
    const registeredMilli = controls.tracking === 'lot' ? entries.reduce((sum, entry) => sum + entry.quantityMilli, 0) : serials.length * 1000;
    if (registeredMilli > controls.untrackedMilli) {
      return { status: 'exceeds_stock', untrackedMilli: controls.untrackedMilli };
    }
    const duplicate = this.#firstDuplicateSerial(serials);
    if (duplicate !== null) {
      return { status: 'duplicate_serial', serialNumber: duplicate };
    }
    const approval = deps.gate.authorize({
      user,
      ownerPin: request.ownerPin,
      deniedAction: 'controlled_stock.register_denied',
      entity: 'product',
      entityId: controls.productId,
      deniedDetail: `tried to register ${registeredMilli} thousandths of ${controls.productName} in lots or serials`,
    });
    if (isRefusal(approval)) {
      return approval;
    }
    this.#store.transaction(() => {
      const entryId = uuidV7();
      const now = new Date().toISOString();
      const trace = this.#postEntry(controls.productId, entries, serials, 'registration', 'registration', entryId, now);
      deps.audit.record({
        userId: user.id,
        action: 'controlled_stock.registered',
        entity: 'product',
        entityId: controls.productId,
        detail: `${controls.productName}: ${trace.lots.map((lot) => `lot ${lot.code} ${lot.quantityMilli}`).join(', ')}${trace.serials.join(', ')}; approved by ${approval.ownerId}`,
      });
      this.#outbox.enqueue(
        'controlled_stock.registered',
        { entryId, productId: controls.productId, ...wireTrace(trace, controls.tracking), registeredBy: user.id, authorizedBy: approval.ownerId },
        now,
      );
    });
    return { status: 'saved', controls: this.controlsOf(controls.productId)! };
  }

  /**
   * Checks whether a serial can be sold with a product.
   *
   * @param productId the product of the line
   * @param serialNumber what was scanned
   * @returns whether it is in the store, new, sold or of another product
   */
  checkSerial(productId: string, serialNumber: string): SerialCheck {
    const row = this.#serialByNumber.get(this.#tenantId, normalizeSerial(serialNumber)) as unknown as SerialRow | undefined;
    if (row === undefined) {
      return { status: 'new' };
    }
    if (row.product_id !== productId) {
      const other = this.#product.get(this.#tenantId, row.product_id) as unknown as ProductRow | undefined;
      return { status: 'other_product', productName: other?.name ?? 'otro producto' };
    }
    return hasLeft(row.last_kind) ? { status: 'sold' } : { status: 'available' };
  }

  /**
   * Checks what the cashier chose for a line before the sale is saved: a serialized product needs one serial per piece, none
   * repeated nor sold; a lot must be a lot of the product.
   *
   * @param productId the product of the line
   * @param productName its name, for the message
   * @param quantityMilli what the line sells
   * @param choice the serials or the lot that came with the line
   * @returns the problem, or null when the line can be saved
   */
  problemWith(productId: string, productName: string, quantityMilli: number, choice: LineChoice): LineChoiceProblem | null {
    const { tracking } = this.flagsOf(productId);
    if (tracking === 'serial') {
      const serials = (choice.serialNumbers ?? []).map(normalizeSerial);
      if (serials.length * 1000 !== quantityMilli || new Set(serials).size !== serials.length) {
        return { status: 'serial_required', productName };
      }
      for (const serial of serials) {
        const check = this.checkSerial(productId, serial);
        if (check.status === 'sold' || check.status === 'other_product') {
          return { status: 'serial_unavailable', serialNumber: serial };
        }
      }
    }
    if (choice.lotId !== undefined) {
      const lot = this.#lotById.get(this.#tenantId, choice.lotId) as unknown as { product_id: string } | undefined;
      if (lot?.product_id !== productId) {
        return { status: 'lot_not_found' };
      }
    }
    return null;
  }

  /**
   * Writes down what the cashier chose for a line of a pending sale. The caller holds the transaction that saves the sale.
   *
   * @param saleId the pending sale
   * @param lineId its line
   * @param productId the product of the line, to keep only what its tracking uses
   * @param choice the serials or the lot
   */
  saveChoiceWithinTransaction(saleId: string, lineId: string, productId: string, choice: LineChoice): void {
    const { tracking } = this.flagsOf(productId);
    let position = 0;
    if (tracking === 'serial') {
      for (const serial of choice.serialNumbers ?? []) {
        position += 1;
        this.#insertChoice.run(lineId, position, this.#tenantId, saleId, normalizeSerial(serial), null);
      }
    }
    if (tracking === 'lot' && choice.lotId !== undefined) {
      this.#insertChoice.run(lineId, position + 1, this.#tenantId, saleId, null, choice.lotId);
    }
  }

  /**
   * Writes down that the cashier confirmed the age of the buyer of a pending sale, once. The caller holds the transaction.
   *
   * @param saleId the pending sale
   * @param confirmedBy the cashier
   */
  confirmAgeWithinTransaction(saleId: string, confirmedBy: string): void {
    this.#insertAgeCheck.run(saleId, this.#tenantId, confirmedBy, new Date().toISOString());
  }

  /**
   * Reads the confirmation of the age of a sale.
   *
   * @param saleId the sale
   * @returns who confirmed it and when, or null when it needed none
   */
  ageCheckOf(saleId: string): { readonly confirmedBy: string; readonly confirmedAt: string } | null {
    const row = this.#ageCheckOf.get(this.#tenantId, saleId) as unknown as { confirmed_by: string; confirmed_at: string } | undefined;
    return row === undefined ? null : { confirmedBy: row.confirmed_by, confirmedAt: row.confirmed_at };
  }

  /**
   * Takes the lots and the serials of the lines of a sale that is being completed: each lot line first from the lot the
   * cashier chose, then FEFO; each serial is marked sold. A serial the register never saw is written down with the sale.
   * The caller holds the transaction that completes the sale, so one never exists without the other. Doing it again does
   * nothing new.
   *
   * @param saleId the sale
   * @param completedAt when it was completed
   * @returns what each line took, by line id; plain lines are left out
   */
  completeSaleWithinTransaction(saleId: string, completedAt: string): Map<string, LineTrace> {
    const today = localDayOf(Date.parse(completedAt));
    const traces = new Map<string, LineTrace>();
    for (const line of this.#linesOf.all(this.#tenantId, saleId) as unknown as { id: string; product_id: string; quantity_milli: number }[]) {
      const { tracking } = this.flagsOf(line.product_id);
      const choices = this.#choicesOf.all(this.#tenantId, line.id) as unknown as { serial_number: string | null; lot_id: string | null }[];
      if (tracking === 'lot') {
        const chosen = choices.find((choice) => choice.lot_id !== null)?.lot_id ?? null;
        const takes = allocateFefo(this.lotsOf(line.product_id), line.quantity_milli, today, chosen);
        for (const take of takes) {
          this.#insertLotMovement.run(uuidV7(), this.#tenantId, take.lotId, line.product_id, 'sale', -take.quantityMilli, 'sale_line', line.id, completedAt);
        }
        traces.set(line.id, { lots: this.#lotsMovedBy('sale_line', line.id, -1), serials: [] });
      } else if (tracking === 'serial') {
        for (const choice of choices.filter((candidate) => candidate.serial_number !== null)) {
          const serialId = this.#serialIdFor(line.product_id, choice.serial_number!, completedAt);
          this.#insertSerialMovement.run(uuidV7(), this.#tenantId, serialId, 'sale', 'sale_line', line.id, completedAt);
        }
        traces.set(line.id, { lots: [], serials: this.#serialsMovedBy('sale_line', line.id) });
      }
    }
    return traces;
  }

  /**
   * Puts back the lots and the serials of a returned line: the lots last taken first, and the serials the cashier names, or
   * the first ones sold when none are named. The caller holds the transaction of the return.
   *
   * @param saleLineId the line of the sale
   * @param returnLineId the line of the return
   * @param productId its product
   * @param quantityMilli what comes back
   * @param occurredAt when
   * @param serialNumbers the serials that come back, if the screen named them
   * @returns what went back, empty for a plain product
   */
  returnLineWithinTransaction(saleLineId: string, returnLineId: string, productId: string, quantityMilli: number, occurredAt: string, serialNumbers?: readonly string[]): LineTrace {
    const { tracking } = this.flagsOf(productId);
    if (tracking === 'lot') {
      const taken = this.#lotsMovedBy('sale_line', saleLineId, -1);
      const returnedBefore = new Map<string, number>();
      for (const row of this.#returnedByLot.all(this.#tenantId, saleLineId) as unknown as { lot_id: string; total: number }[]) {
        returnedBefore.set(row.lot_id, row.total);
      }
      let remaining = quantityMilli;
      for (const take of [...taken].reverse()) {
        const open = take.quantityMilli - (returnedBefore.get(take.lotId) ?? 0);
        const back = Math.min(remaining, open);
        if (back > 0) {
          this.#insertLotMovement.run(uuidV7(), this.#tenantId, take.lotId, productId, 'return', back, 'return_line', returnLineId, occurredAt);
          remaining -= back;
        }
      }
      return { lots: this.#lotsMovedBy('return_line', returnLineId, 1), serials: [] };
    }
    if (tracking === 'serial') {
      const sold = this.#serialsMovedBy('sale_line', saleLineId);
      const named = (serialNumbers ?? []).map(normalizeSerial).filter((serial) => sold.includes(serial));
      const stillSold = sold.filter((serial) => this.checkSerial(productId, serial).status === 'sold');
      const back = (named.length > 0 ? named : stillSold).filter((serial) => stillSold.includes(serial)).slice(0, Math.floor(quantityMilli / 1000));
      for (const serial of back) {
        const row = this.#serialByNumber.get(this.#tenantId, serial) as unknown as SerialRow;
        this.#insertSerialMovement.run(uuidV7(), this.#tenantId, row.id, 'return', 'return_line', returnLineId, occurredAt);
      }
      return { lots: [], serials: this.#serialsMovedBy('return_line', returnLineId) };
    }
    return { lots: [], serials: [] };
  }

  /**
   * Checks the lots or serials of a line that arrives, before anything is written.
   *
   * @param productId the product of the line
   * @param quantityMilli what arrives
   * @param lots its lots, if it is followed by lot
   * @param serials its serials, if it is followed by serial
   * @returns the problem in words for the screen, or null
   * @throws RangeError if a lot, a date or a serial is malformed
   */
  receiptProblem(productId: string, quantityMilli: number, lots: readonly LotEntry[] = [], serials: readonly string[] = []): string | null {
    const { tracking } = this.flagsOf(productId);
    const entries = lots.map(checkLotEntry);
    const normalized = serials.map(normalizeSerial);
    normalized.forEach(checkSerialText);
    if (tracking === 'lot' && entries.length > 0 && entries.reduce((sum, entry) => sum + entry.quantityMilli, 0) !== quantityMilli) {
      return 'lots_do_not_add_up';
    }
    if (tracking === 'serial' && normalized.length > 0 && normalized.length * 1000 !== quantityMilli) {
      return 'serials_do_not_add_up';
    }
    if (this.#firstDuplicateSerial(normalized) !== null) {
      return 'duplicate_serial';
    }
    return null;
  }

  /**
   * Writes the lots or serials of a line that arrived. A line of a followed product that arrives without them simply adds
   * to the stock that is in no lot. The caller holds the transaction of the receipt.
   *
   * @param receiptLineId the line of the receipt
   * @param productId its product
   * @param lots its lots
   * @param serials its serials
   * @param occurredAt when it arrived
   * @returns what was written, with the id of each lot
   */
  receiveWithinTransaction(receiptLineId: string, productId: string, lots: readonly LotEntry[], serials: readonly string[], occurredAt: string): LineTrace {
    const { tracking } = this.flagsOf(productId);
    return this.#postEntry(productId, tracking === 'lot' ? lots.map(checkLotEntry) : [], tracking === 'serial' ? serials.map(normalizeSerial) : [], 'receipt', 'receipt_line', receiptLineId, occurredAt);
  }

  /**
   * Lists the lots that expire within the next days or already expired, with something left.
   *
   * @param now the moment, so tests can fix the day
   * @returns the alerts, the earliest first
   */
  expiryAlerts(now: number = Date.now()): ExpiryAlert[] {
    const today = localDayOf(now);
    const limit = new Date(Date.parse(`${today}T00:00:00Z`) + NEAR_EXPIRY_DAYS * 86_400_000).toISOString().slice(0, 10);
    return (this.#alerts.all(this.#tenantId, limit) as unknown as AlertRow[]).map((row) => ({
      productId: row.product_id,
      productName: row.product_name,
      unit: row.base_unit,
      lotId: row.id,
      code: row.code,
      expiresOn: row.expires_on!,
      quantityMilli: row.left_milli,
      daysLeft: daysUntil(row.expires_on!, today),
    }));
  }

  /**
   * Writes off what is left of a lot, such as when it expired: a `waste` movement of the product and of its lot, audited
   * and sent as `stock.adjusted` with the lot.
   *
   * @param request the lot, how much, why and the PIN of an owner for a cashier
   * @returns whether it was written off
   * @throws Error if nobody is signed in
   * @throws RangeError if the quantity is not above zero or the reason is empty
   */
  writeOffLot(request: WriteOffLotRequest): WriteOffLotResult {
    const { user, deps } = this.#signedIn();
    const lot = this.#lotById.get(this.#tenantId, request.lotId) as unknown as (LotRow & { product_id: string }) | undefined;
    if (lot === undefined) {
      return { status: 'lot_not_found' };
    }
    if (!Number.isSafeInteger(request.quantityMilli) || request.quantityMilli <= 0) {
      throw new RangeError('A write-off takes a quantity above zero');
    }
    const reason = request.reason.trim();
    if (reason === '' || reason.length > 200) {
      throw new RangeError('A write-off needs a reason of at most 200 characters');
    }
    if (request.quantityMilli > lot.quantity_milli) {
      return { status: 'exceeds_lot', quantityMilli: lot.quantity_milli };
    }
    const approval = deps.gate.authorize({
      user,
      ownerPin: request.ownerPin,
      deniedAction: 'stock.waste_denied',
      entity: 'product',
      entityId: lot.product_id,
      deniedDetail: `tried to write off ${request.quantityMilli} thousandths of lot ${lot.code}`,
    });
    if (isRefusal(approval)) {
      return approval;
    }
    this.#store.transaction(() => {
      const movementId = uuidV7();
      const now = new Date().toISOString();
      postWith(this.#insertStock, this.#tenantId, [{ productId: lot.product_id, type: 'waste', quantityMilli: -request.quantityMilli, source: 'adjustment', sourceId: movementId }]);
      this.#insertLotMovement.run(uuidV7(), this.#tenantId, lot.id, lot.product_id, 'write_off', -request.quantityMilli, 'adjustment', movementId, now);
      deps.audit.record({
        userId: user.id,
        action: 'stock.waste',
        entity: 'product',
        entityId: lot.product_id,
        detail: `${-request.quantityMilli} thousandths of lot ${lot.code}: ${reason}${approval.ownerId === user.id ? '' : `; approved by ${approval.ownerId}`}`,
      });
      this.#outbox.enqueue(
        'stock.adjusted',
        {
          movementId,
          productId: lot.product_id,
          movementType: 'waste',
          quantityMilli: -request.quantityMilli,
          reason,
          userId: user.id,
          ...(approval.ownerId === user.id ? {} : { authorizedBy: approval.ownerId }),
          lot: { lotId: lot.id, code: lot.code, expiresOn: lot.expires_on },
        },
        now,
      );
    });
    return { status: 'saved' };
  }

  /**
   * Follows a serial from where it came in to where it went, for a warranty or a repair (F4-17).
   *
   * @param serialNumber what was scanned or typed
   * @returns its history, or null if the register never saw it
   */
  traceSerial(serialNumber: string): SerialTrace | null {
    const row = this.#serialByNumber.get(this.#tenantId, normalizeSerial(serialNumber)) as unknown as SerialRow | undefined;
    if (row === undefined) {
      return null;
    }
    const product = this.#product.get(this.#tenantId, row.product_id) as unknown as ProductRow | undefined;
    const events = (this.#serialEvents.all(this.#tenantId, row.id) as unknown as { kind: SerialEvent['kind']; occurred_at: string; sale_id: string | null; sale_folio: number | null }[]).map(
      (event): SerialEvent => ({ kind: event.kind, occurredAt: event.occurred_at, saleFolio: event.sale_folio, saleId: event.sale_id }),
    );
    return { serialNumber: row.serial_number, productId: row.product_id, productName: product?.name ?? '', inStock: !hasLeft(row.last_kind), events };
  }

  /**
   * Reads what a sale line took from lots and serials, as the outbox sends it.
   *
   * @param saleLineId the line
   * @returns its lots and serials
   */
  traceOfSaleLine(saleLineId: string): LineTrace {
    return { lots: this.#lotsMovedBy('sale_line', saleLineId, -1), serials: this.#serialsMovedBy('sale_line', saleLineId) };
  }

  #signedIn(): { user: NonNullable<ReturnType<AuthService['currentUser']>>; deps: TraceabilityDependencies } {
    const user = this.#deps?.auth.currentUser() ?? null;
    if (this.#deps === null || user === null) {
      throw new Error('Changing the controlled products needs a person signed in');
    }
    return { user, deps: this.#deps };
  }

  #postEntry(productId: string, lots: readonly LotEntry[], serials: readonly string[], kind: 'receipt' | 'registration', source: string, sourceId: string, occurredAt: string): LineTrace {
    for (const entry of lots) {
      const lotId = this.#lotIdFor(productId, entry, occurredAt);
      this.#insertLotMovement.run(uuidV7(), this.#tenantId, lotId, productId, kind, entry.quantityMilli, source, sourceId, occurredAt);
    }
    for (const serial of serials) {
      const existing = this.#serialByNumber.get(this.#tenantId, serial) as unknown as SerialRow | undefined;
      const serialId = existing?.id ?? uuidV7();
      if (existing === undefined) {
        this.#insertSerial.run(serialId, this.#tenantId, productId, serial, occurredAt);
      }
      this.#insertSerialMovement.run(uuidV7(), this.#tenantId, serialId, kind, source, sourceId, occurredAt);
    }
    return { lots: this.#lotsMovedBy(source, sourceId, 1), serials: this.#serialsMovedBy(source, sourceId) };
  }

  /**
   * Takes the lots or the serials of a line that leaves for another branch (F4-06, ADR 0151): the lots by FEFO, like a sale,
   * and the serials named, or the first ones in the store when none are named. The caller holds the transaction.
   *
   * @param transferLineId the line of the transfer, the source of the movements
   * @param productId its product
   * @param quantityMilli what leaves
   * @param occurredAt when
   * @param serialNumbers the serials that leave, if the screen named them
   * @returns what left, empty for a plain product
   */
  sendTransferLineWithinTransaction(transferLineId: string, productId: string, quantityMilli: number, occurredAt: string, serialNumbers?: readonly string[]): LineTrace {
    const { tracking } = this.flagsOf(productId);
    if (tracking === 'lot') {
      for (const take of allocateFefo(this.lotsOf(productId), quantityMilli, localDayOf(Date.parse(occurredAt)))) {
        this.#insertLotMovement.run(uuidV7(), this.#tenantId, take.lotId, productId, 'transfer_out', -take.quantityMilli, 'transfer_sent', transferLineId, occurredAt);
      }
      return { lots: this.#lotsMovedBy('transfer_sent', transferLineId, -1), serials: [] };
    }
    if (tracking === 'serial') {
      const inStore = (this.#serialsInStock.all(this.#tenantId, productId) as unknown as { serial_number: string }[]).map((row) => row.serial_number);
      const pieces = Math.floor(quantityMilli / 1000);
      const leaving = serialNumbers === undefined || serialNumbers.length === 0 ? inStore.slice(0, pieces) : serialNumbers.map(normalizeSerial).filter((serial) => inStore.includes(serial));
      for (const serial of leaving) {
        this.#insertSerialMovement.run(uuidV7(), this.#tenantId, this.#serialIdFor(productId, serial, occurredAt), 'transfer_out', 'transfer_sent', transferLineId, occurredAt);
      }
      return { lots: [], serials: this.#serialsMovedBy('transfer_sent', transferLineId) };
    }
    return { lots: [], serials: [] };
  }

  /**
   * Puts into this branch the lots or serials of a received line, out of what was sent: the lots in the order they left,
   * up to what arrived, and as many serials as whole pieces arrived. A lot is found by its product and code. The caller
   * holds the transaction.
   *
   * @param transferLineId the line of the transfer
   * @param productId its product
   * @param sent the lots and serials that left with the line
   * @param receivedMilli what arrived
   * @param occurredAt when
   * @returns what entered
   */
  receiveTransferLineWithinTransaction(transferLineId: string, productId: string, sent: LineTrace, receivedMilli: number, occurredAt: string): LineTrace {
    let remaining = receivedMilli;
    for (const lot of sent.lots) {
      const take = Math.min(remaining, lot.quantityMilli);
      if (take <= 0) {
        break;
      }
      const lotId = this.#lotIdFor(productId, { code: lot.code, expiresOn: lot.expiresOn, quantityMilli: take }, occurredAt);
      this.#insertLotMovement.run(uuidV7(), this.#tenantId, lotId, productId, 'transfer_in', take, 'transfer_received', transferLineId, occurredAt);
      remaining -= take;
    }
    for (const serial of sent.serials.slice(0, Math.floor(receivedMilli / 1000))) {
      this.#insertSerialMovement.run(uuidV7(), this.#tenantId, this.#serialIdFor(productId, serial, occurredAt), 'transfer_in', 'transfer_received', transferLineId, occurredAt);
    }
    return { lots: this.#lotsMovedBy('transfer_received', transferLineId, 1), serials: this.#serialsMovedBy('transfer_received', transferLineId) };
  }

  /**
   * Writes a movement of a lot that another register of this branch made, as the branch feed brings it (ADR 0151). The
   * lot is found by product and code, so a lot this register already has keeps its id; a movement it already has, its own
   * coming back included, changes nothing. The caller holds the transaction of the page.
   *
   * @param movement the movement as the core sends it
   */
  applyLotMovementFromCore(movement: CoreLotMovement): void {
    const existing = this.#lotByCode.get(this.#tenantId, movement.productId, movement.code) as unknown as { id: string } | undefined;
    let lotId = existing?.id;
    if (lotId === undefined) {
      lotId = movement.lotId;
      this.#insertLot.run(lotId, this.#tenantId, movement.productId, movement.code, movement.expiresOn, movement.occurredAt);
    }
    this.#insertLotMovement.run(uuidV7(), this.#tenantId, lotId, movement.productId, movement.kind, movement.quantityMilli, movement.source, movement.sourceId, movement.occurredAt);
  }

  /**
   * Writes a movement of a serial that another register of this branch made, found by its number (ADR 0151). The caller
   * holds the transaction of the page.
   *
   * @param movement the movement as the core sends it
   */
  applySerialMovementFromCore(movement: CoreSerialMovement): void {
    const existing = this.#serialByNumber.get(this.#tenantId, movement.serialNumber) as unknown as SerialRow | undefined;
    let serialId = existing?.id;
    if (serialId === undefined) {
      serialId = movement.serialId;
      this.#insertSerial.run(serialId, this.#tenantId, movement.productId, movement.serialNumber, movement.occurredAt);
    }
    this.#insertSerialMovement.run(uuidV7(), this.#tenantId, serialId, movement.kind, movement.source, movement.sourceId, movement.occurredAt);
  }

  /** The lot of a product with that code, created the first time it arrives. The first expiry written for a code stays. */
  #lotIdFor(productId: string, entry: LotEntry, occurredAt: string): string {
    const existing = this.#lotByCode.get(this.#tenantId, productId, entry.code) as unknown as { id: string } | undefined;
    if (existing !== undefined) {
      return existing.id;
    }
    const lotId = uuidV7();
    this.#insertLot.run(lotId, this.#tenantId, productId, entry.code, entry.expiresOn, occurredAt);
    return lotId;
  }

  /** The serial with that number, written down now when a sale brings one the register never saw. */
  #serialIdFor(productId: string, serialNumber: string, occurredAt: string): string {
    const existing = this.#serialByNumber.get(this.#tenantId, serialNumber) as unknown as SerialRow | undefined;
    if (existing !== undefined) {
      return existing.id;
    }
    const serialId = uuidV7();
    this.#insertSerial.run(serialId, this.#tenantId, productId, serialNumber, occurredAt);
    return serialId;
  }

  #firstDuplicateSerial(serials: readonly string[]): string | null {
    const seen = new Set<string>();
    for (const serial of serials) {
      if (seen.has(serial) || this.#serialByNumber.get(this.#tenantId, serial) !== undefined) {
        return serial;
      }
      seen.add(serial);
    }
    return null;
  }

  #lotsMovedBy(source: string, sourceId: string, sign: 1 | -1): LotTake[] {
    return (this.#lotMovementsOf.all(this.#tenantId, source, sourceId) as unknown as LotRow[]).map((row) => ({
      lotId: row.id,
      code: row.code,
      expiresOn: row.expires_on,
      quantityMilli: sign * row.quantity_milli,
    }));
  }

  #serialsMovedBy(source: string, sourceId: string): string[] {
    return (this.#serialMovementsOf.all(this.#tenantId, source, sourceId) as unknown as { serial_number: string }[]).map((row) => row.serial_number);
  }

  /**
   * How much of the stock of a product is in lots, for the tests and the ledger check.
   *
   * @param productId the product
   * @returns the sum of its lots, in thousandths
   */
  lotTotalOf(productId: string): number {
    return (this.#lotTotalOf.get(this.#tenantId, productId) as unknown as { total: number }).total;
  }

  /**
   * How many serials of a product are in the store.
   *
   * @param productId the product
   * @returns the count
   */
  serialCountOf(productId: string): number {
    return (this.#serialCount.get(this.#tenantId, productId) as unknown as { total: number }).total;
  }
}

/**
 * The lots or serials of an entry as the contract carries them: only the ones its tracking uses.
 *
 * @param trace what was written
 * @param tracking how the product is followed
 * @returns `{ lots }`, `{ serials }` or nothing
 */
export function wireTrace(trace: LineTrace, tracking: StockTracking): { lots?: readonly LotTake[]; serials?: readonly string[] } {
  if (tracking === 'lot' && trace.lots.length > 0) {
    return { lots: trace.lots.map(({ lotId, code, expiresOn, quantityMilli }) => ({ lotId, code, expiresOn, quantityMilli })) };
  }
  if (tracking === 'serial' && trace.serials.length > 0) {
    return { serials: trace.serials };
  }
  return {};
}

/** Whether a serial is no longer in this branch after its last movement: sold, or sent to another branch (ADR 0151). */
function hasLeft(lastKind: string | null): boolean {
  return lastKind === 'sale' || lastKind === 'transfer_out';
}

function toLotBalance(row: LotRow): LotBalance {
  return { lotId: row.id, code: row.code, expiresOn: row.expires_on, quantityMilli: row.quantity_milli };
}

/**
 * Checks one lot that arrives or is registered.
 *
 * @param entry the lot
 * @returns the lot with its code as the register keeps it
 * @throws RangeError if the code, the date or the quantity is not valid
 */
export function checkLotEntry(entry: LotEntry): LotEntry {
  const code = normalizeLotCode(entry.code);
  if (code === '' || code.length > MAX_LOT_CODE_LENGTH) {
    throw new RangeError(`A lot code has 1 to ${MAX_LOT_CODE_LENGTH} characters`);
  }
  if (entry.expiresOn !== null && !isCalendarDay(entry.expiresOn)) {
    throw new RangeError('The expiry of a lot is a day such as 2027-03-31');
  }
  if (!Number.isSafeInteger(entry.quantityMilli) || entry.quantityMilli <= 0 || entry.quantityMilli > 100_000_000) {
    throw new RangeError('A lot takes a quantity above zero');
  }
  return { code, expiresOn: entry.expiresOn, quantityMilli: entry.quantityMilli };
}

function checkSerialText(serial: string): void {
  if (serial === '' || serial.length > MAX_SERIAL_LENGTH) {
    throw new RangeError(`A serial number has 1 to ${MAX_SERIAL_LENGTH} characters`);
  }
}

/**
 * Checks the size of a list of lots or serials that crossed the bridge.
 *
 * @param count how many
 * @throws RangeError when there are too many
 */
export function assertTraceCount(count: number): void {
  if (count > MAX_TRACE_ENTRIES) {
    throw new RangeError(`At most ${MAX_TRACE_ENTRIES} lots or serials at a time`);
  }
}
