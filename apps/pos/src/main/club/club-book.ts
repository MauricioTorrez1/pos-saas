import type { StatementSync } from 'node:sqlite';

import { taxRateOf, type TaxRate } from '@pos-saas/money';

import type { UserSummary } from '../../shared/auth';
import {
  addMonths,
  costFloorPriceE4,
  DEFAULT_CLUB_SETTINGS,
  earningCents,
  lineEarns,
  listUnitPriceE4,
  MAX_TRADE_LENGTH,
  maxRedeemableCents,
  pointsFor,
  pointsToRestore,
  pointsToReverse,
  priceListProblem,
  readLedger,
  settingsProblem,
  type ClubChangeResult,
  type ClubMember,
  type ClubReport,
  type ClubReportRow,
  type ClubSettings,
  type CustomerPrices,
  type LoyaltyEntry,
  type LoyaltyEntryKind,
  type LoyaltySummary,
  type PointsRefusal,
  type PriceList,
  type RedeemOptions,
  type SaveClubSettingsRequest,
  type SaveMemberRequest,
  type SavePriceListRequest,
} from '../../shared/club';
import { MISC_PRODUCT_ID } from '../../shared/miscellaneous';
import type { AuditLog } from '../audit/audit-log';
import { isRefusal, type OwnerGate } from '../auth/owner-gate';
import type { LocalStore } from '../local-store/local-store';
import { SyncOutbox } from '../sync/sync-outbox';
import { uuidV7 } from '../uuid-v7';

/** What the club needs besides the database. */
export interface ClubBookDependencies {
  readonly audit: Pick<AuditLog, 'record'>;
  readonly gate: Pick<OwnerGate, 'authorize'>;
  readonly now?: () => Date;
}

/** A product as the club prices it. */
export interface PricedProduct {
  readonly id: string;
  readonly unitPriceE4: number;
  readonly taxRate: TaxRate;
}

/** One part of what a sale was paid with, as the club reads it. */
export interface PaidPart {
  readonly method: string;
  readonly amountCents: number;
}

/** What the ticket of a sale of a member says about the club. */
export interface ClubTicketInfo {
  readonly priceListName: string | null;
  /** What the member saved against the public price, in cents. */
  readonly savedCents: number;
  readonly pointsEarned: number;
  readonly pointsRedeemed: number;
  readonly balancePoints: number;
}

interface SettingsRow {
  readonly points_enabled: number;
  readonly cents_per_point: number;
  readonly point_value_cents: number;
  readonly expiry_months: number;
  readonly margin_floor_bp: number;
}

interface PriceListRow {
  readonly id: string;
  readonly name: string;
  readonly discount_bp: number;
  readonly is_active: number;
}

interface MemberRow {
  readonly customer_id: string;
  readonly customer_name: string;
  readonly trade: string | null;
  readonly price_list_id: string | null;
  readonly price_list_name: string | null;
  readonly list_active: number | null;
  readonly discount_bp: number | null;
  readonly is_active: number;
  readonly joined_at: string;
}

interface EntryRow {
  readonly id: string;
  readonly kind: LoyaltyEntryKind;
  readonly points: number;
  readonly occurred_at: string;
  readonly expires_at: string | null;
  readonly lot_id: string | null;
  readonly folio: number | null;
}

interface ProductCostRow {
  readonly unit_price_e4: number;
  readonly tax_factor: 'rate' | 'exempt';
  readonly tax_rate_bp: number;
  readonly cost_e6: number | null;
}

interface SaleLineRow {
  readonly id: string;
  readonly product_id: string;
  readonly quantity_milli: number;
  readonly unit_price_e4: number;
  readonly tax_factor: 'rate' | 'exempt';
  readonly tax_rate_bp: number;
  readonly line_total_cents: number;
}

interface ClubSaleRow {
  readonly customer_id: string;
  readonly price_list_name: string | null;
  readonly regular_total_cents: number;
  readonly total_cents: number;
  readonly eligible_cents: number;
  readonly paid_now_cents: number;
  readonly cents_per_point: number;
}

/** A new movement of the points ledger. */
interface NewEntry {
  readonly customerId: string;
  readonly kind: LoyaltyEntryKind;
  readonly points: number;
  readonly occurredAt: string;
  readonly expiresAt?: string | null;
  readonly lotId?: string | null;
  readonly saleId?: string | null;
  readonly returnId?: string | null;
  readonly accountPaymentId?: string | null;
  readonly valueCents?: number | null;
}

/** Payment parts that bring no money in at the counter, so they earn no points now. */
const NOT_PAID_NOW = new Set(['account', 'points']);

/**
 * The tradesmen club at this register (F2-06, RF-056, ADR 0101): the price lists, the members and the points ledger.
 *
 * The ledger `loyalty_entry` only appends. A sale writes its earn and redeem through {@link onSaleCompleted}, which the sale
 * store calls inside the transaction that completes the sale; a return and a payment on account do the same in theirs.
 * Each movement is queued for the core in that transaction, so a movement never exists without its operation.
 */
export class ClubBook {
  readonly #store: LocalStore;
  readonly #tenantId: string;
  readonly #deps: ClubBookDependencies;
  readonly #outbox: SyncOutbox;
  readonly #settings: StatementSync;
  readonly #lists: StatementSync;
  readonly #list: StatementSync;
  readonly #items: StatementSync;
  readonly #item: StatementSync;
  readonly #members: StatementSync;
  readonly #member: StatementSync;
  readonly #customer: StatementSync;
  readonly #entries: StatementSync;
  readonly #insertEntry: StatementSync;
  readonly #productCost: StatementSync;
  readonly #saleLines: StatementSync;
  readonly #saleHead: StatementSync;
  readonly #clubSale: StatementSync;
  readonly #saleEntries: StatementSync;
  readonly #eligibleRefunded: StatementSync;
  readonly #refundedInPoints: StatementSync;
  readonly #customersWithPoints: StatementSync;
  readonly #salesByMember: StatementSync;

  /**
   * @param store the open local database
   * @param tenantId the business
   * @param deps the audit log, the owner gate and the clock
   */
  constructor(store: LocalStore, tenantId: string, deps: ClubBookDependencies) {
    this.#store = store;
    this.#tenantId = tenantId;
    this.#deps = deps;
    this.#outbox = new SyncOutbox(store, tenantId);
    this.#settings = store.prepare(
      'SELECT points_enabled, cents_per_point, point_value_cents, expiry_months, margin_floor_bp FROM club_settings WHERE tenant_id = ?',
    );
    this.#lists = store.prepare('SELECT id, name, discount_bp, is_active FROM price_list WHERE tenant_id = ? ORDER BY lower(name), id');
    this.#list = store.prepare('SELECT id, name, discount_bp, is_active FROM price_list WHERE tenant_id = ? AND id = ?');
    this.#items = store.prepare(`
      SELECT i.product_id, coalesce(p.name, 'Producto') AS product_name, i.unit_price_e4 FROM price_list_item i
      LEFT JOIN product p ON p.id = i.product_id
      WHERE i.tenant_id = ? AND i.price_list_id = ? ORDER BY product_name, i.product_id
    `);
    this.#item = store.prepare('SELECT unit_price_e4 FROM price_list_item WHERE tenant_id = ? AND price_list_id = ? AND product_id = ?');
    const memberSelect = `
      SELECT m.customer_id, c.name AS customer_name, m.trade, m.price_list_id, l.name AS price_list_name,
             l.is_active AS list_active, l.discount_bp, m.is_active, m.joined_at
      FROM club_member m JOIN customer c ON c.id = m.customer_id LEFT JOIN price_list l ON l.id = m.price_list_id
    `;
    this.#members = store.prepare(`${memberSelect} WHERE m.tenant_id = ? ORDER BY c.name, m.customer_id`);
    this.#member = store.prepare(`${memberSelect} WHERE m.tenant_id = ? AND m.customer_id = ?`);
    this.#customer = store.prepare('SELECT id, name, erased_at FROM customer WHERE tenant_id = ? AND id = ?');
    this.#entries = store.prepare(`
      SELECT e.id, e.kind, e.points, e.occurred_at, e.expires_at, e.lot_id, s.folio
      FROM loyalty_entry e LEFT JOIN sale s ON s.id = e.sale_id
      WHERE e.tenant_id = ? AND e.customer_id = ? ORDER BY e.occurred_at, e.rowid
    `);
    this.#insertEntry = store.prepare(`
      INSERT INTO loyalty_entry (id, tenant_id, customer_id, kind, points, occurred_at, expires_at, lot_id, sale_id, return_id,
                                 account_payment_id, value_cents)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    this.#productCost = store.prepare(`
      SELECT p.unit_price_e4, p.tax_factor, p.tax_rate_bp,
             coalesce(p.unit_cost_e6, (SELECT m.unit_cost_e6 FROM stock_movement m
                                       WHERE m.tenant_id = ?1 AND m.product_id = p.id AND m.unit_cost_e6 IS NOT NULL
                                       ORDER BY m.rowid DESC LIMIT 1)) AS cost_e6
      FROM product p WHERE p.tenant_id = ?1 AND p.id = ?2
    `);
    this.#saleLines = store.prepare(`
      SELECT id, product_id, quantity_milli, unit_price_e4, tax_factor, tax_rate_bp, line_total_cents
      FROM sale_line WHERE tenant_id = ? AND sale_id = ? ORDER BY line_number
    `);
    this.#saleHead = store.prepare('SELECT customer_id, total_cents, status FROM sale WHERE tenant_id = ? AND id = ?');
    this.#clubSale = store.prepare(`
      SELECT customer_id, price_list_name, regular_total_cents, total_cents, eligible_cents, paid_now_cents, cents_per_point
      FROM club_sale WHERE tenant_id = ? AND sale_id = ?
    `);
    this.#saleEntries = store.prepare(`
      SELECT kind, points, value_cents FROM loyalty_entry WHERE tenant_id = ? AND sale_id = ?
    `);
    this.#eligibleRefunded = store.prepare(`
      SELECT coalesce(sum(rl.refund_cents), 0) AS cents FROM sale_return_line rl
      JOIN club_sale_line cl ON cl.sale_line_id = rl.sale_line_id
      WHERE cl.tenant_id = ? AND cl.sale_id = ? AND cl.earns = 1
    `);
    this.#refundedInPoints = store.prepare(`
      SELECT coalesce(sum(rp.amount_cents), 0) AS cents FROM refund_payment rp JOIN sale_return r ON r.id = rp.return_id
      WHERE r.tenant_id = ? AND r.sale_id = ? AND rp.method = 'points'
    `);
    this.#customersWithPoints = store.prepare('SELECT DISTINCT customer_id FROM loyalty_entry WHERE tenant_id = ?');
    this.#salesByMember = store.prepare(`
      SELECT customer_id, count(*) AS sale_count, coalesce(sum(total_cents), 0) AS sales_cents
      FROM sale WHERE tenant_id = ? AND status = 'completed' AND customer_id IS NOT NULL GROUP BY customer_id
    `);
  }

  /**
   * Reads the points rules of the owner.
   *
   * @returns the settings, or the defaults when the owner never saved any
   */
  settings(): ClubSettings {
    const row = this.#settings.get(this.#tenantId) as SettingsRow | undefined;
    if (row === undefined) {
      return DEFAULT_CLUB_SETTINGS;
    }
    return {
      pointsEnabled: row.points_enabled === 1,
      centsPerPoint: row.cents_per_point,
      pointValueCents: row.point_value_cents,
      expiryMonths: row.expiry_months,
      marginFloorBp: row.margin_floor_bp,
    };
  }

  /**
   * Changes the points rules. Only the owner, or a cashier with the PIN of an owner. Points already earned keep the date
   * they expire on; the new rules apply to what comes next.
   *
   * @param request the new settings and the PIN when a cashier asks
   * @param user who asks
   * @returns `saved`, or why not
   */
  saveSettings(request: SaveClubSettingsRequest, user: UserSummary): ClubChangeResult<ClubSettings> {
    const problem = settingsProblem(request.settings);
    if (problem !== null) {
      return { status: 'invalid', message: problem };
    }
    const approval = this.#approve(user, request.ownerPin, 'club.settings_denied', 'club', 'settings', 'tried to change the points rules');
    if (isRefusal(approval)) {
      return approval;
    }
    const { pointsEnabled, centsPerPoint, pointValueCents, expiryMonths, marginFloorBp } = request.settings;
    this.#store.transaction(() => {
      this.#store
        .prepare(`
          INSERT INTO club_settings (tenant_id, points_enabled, cents_per_point, point_value_cents, expiry_months, margin_floor_bp, updated_by, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT (tenant_id) DO UPDATE SET points_enabled = excluded.points_enabled, cents_per_point = excluded.cents_per_point,
            point_value_cents = excluded.point_value_cents, expiry_months = excluded.expiry_months,
            margin_floor_bp = excluded.margin_floor_bp, updated_by = excluded.updated_by, updated_at = excluded.updated_at
        `)
        .run(this.#tenantId, pointsEnabled ? 1 : 0, centsPerPoint, pointValueCents, expiryMonths, marginFloorBp, user.id, this.#nowIso());
      this.#deps.audit.record({
        userId: user.id,
        action: 'club.settings_changed',
        entity: 'club',
        entityId: 'settings',
        detail: `points ${pointsEnabled ? 'on' : 'off'}, ${centsPerPoint} cents per point worth ${pointValueCents}, expire after ${expiryMonths} months, margin floor ${marginFloorBp} bp; approved by ${approval.ownerId}`,
      });
    });
    return { status: 'saved', value: this.settings() };
  }

  /**
   * Reads every price list with its special prices.
   *
   * @returns the lists, by name
   */
  priceLists(): PriceList[] {
    return (this.#lists.all(this.#tenantId) as unknown as PriceListRow[]).map((row) => this.#toList(row));
  }

  /**
   * Adds a price list or changes one, with its special prices. Only the owner, or a cashier with the PIN of an owner.
   *
   * @param request the list and the PIN when a cashier asks
   * @param user who asks
   * @returns `saved` with the list, or why not
   */
  savePriceList(request: SavePriceListRequest, user: UserSummary): ClubChangeResult<PriceList> {
    const problem = priceListProblem(request);
    if (problem !== null) {
      return { status: 'invalid', message: problem };
    }
    const name = request.name.trim();
    const existing = request.priceListId === undefined ? undefined : (this.#list.get(this.#tenantId, request.priceListId) as PriceListRow | undefined);
    if (request.priceListId !== undefined && existing === undefined) {
      return { status: 'not_found' };
    }
    const clash = this.priceLists().find((list) => list.name.toLowerCase() === name.toLowerCase() && list.id !== request.priceListId);
    if (clash !== undefined) {
      return { status: 'invalid', message: `Ya hay una lista que se llama «${clash.name}».` };
    }
    const id = request.priceListId ?? uuidV7();
    const approval = this.#approve(user, request.ownerPin, 'club.price_list_denied', 'price_list', id, 'tried to change a price list');
    if (isRefusal(approval)) {
      return approval;
    }
    const now = this.#nowIso();
    this.#store.transaction(() => {
      if (existing === undefined) {
        this.#store
          .prepare('INSERT INTO price_list (id, tenant_id, name, discount_bp, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
          .run(id, this.#tenantId, name, request.discountBp, request.isActive ? 1 : 0, now, now);
      } else {
        this.#store
          .prepare('UPDATE price_list SET name = ?, discount_bp = ?, is_active = ?, updated_at = ? WHERE tenant_id = ? AND id = ?')
          .run(name, request.discountBp, request.isActive ? 1 : 0, now, this.#tenantId, id);
        this.#store.prepare('DELETE FROM price_list_item WHERE tenant_id = ? AND price_list_id = ?').run(this.#tenantId, id);
      }
      const insert = this.#store.prepare('INSERT INTO price_list_item (price_list_id, product_id, tenant_id, unit_price_e4) VALUES (?, ?, ?, ?)');
      for (const item of request.specialPrices) {
        insert.run(id, item.productId, this.#tenantId, item.unitPriceE4);
      }
      this.#deps.audit.record({
        userId: user.id,
        action: 'club.price_list_saved',
        entity: 'price_list',
        entityId: id,
        detail: `${name}: ${request.discountBp} bp off, ${request.specialPrices.length} special prices, ${request.isActive ? 'active' : 'inactive'}; approved by ${approval.ownerId}`,
      });
    });
    return { status: 'saved', value: this.#toList(this.#list.get(this.#tenantId, id) as unknown as PriceListRow) };
  }

  /**
   * Reads every member of the club, active or not.
   *
   * @returns the members, by name
   */
  members(): ClubMember[] {
    return (this.#members.all(this.#tenantId) as unknown as MemberRow[]).map(toMember);
  }

  /**
   * Reads whether a customer is in the club.
   *
   * @param customerId the customer
   * @returns the member, or null if the customer was never enrolled
   */
  memberOf(customerId: string): ClubMember | null {
    const row = this.#member.get(this.#tenantId, customerId) as MemberRow | undefined;
    return row === undefined ? null : toMember(row);
  }

  /**
   * Enrolls a customer, changes the trade or the list of a member, or takes a member out. The points stay: a member who
   * leaves keeps what was earned and can still redeem it. Only the owner, or a cashier with the PIN of an owner.
   *
   * @param request the customer, the trade, the list, whether the member is active, and the PIN when a cashier asks
   * @param user who asks
   * @returns `saved` with the member, or why not
   */
  saveMember(request: SaveMemberRequest, user: UserSummary): ClubChangeResult<ClubMember> {
    const customer = this.#customer.get(this.#tenantId, request.customerId) as { erased_at: string | null } | undefined;
    if (customer === undefined) {
      return { status: 'not_found' };
    }
    if (customer.erased_at !== null) {
      return { status: 'invalid', message: 'El cliente pidió borrar sus datos; no puede entrar al club.' };
    }
    const trade = request.trade?.trim() ?? '';
    if ([...trade].length > MAX_TRADE_LENGTH) {
      return { status: 'invalid', message: `El oficio tiene hasta ${MAX_TRADE_LENGTH} letras.` };
    }
    if (request.priceListId !== null && this.#list.get(this.#tenantId, request.priceListId) === undefined) {
      return { status: 'invalid', message: 'Esa lista de precios ya no existe.' };
    }
    const approval = this.#approve(user, request.ownerPin, 'club.member_denied', 'customer', request.customerId, 'tried to change a club member');
    if (isRefusal(approval)) {
      return approval;
    }
    const now = this.#nowIso();
    this.#store.transaction(() => {
      this.#store
        .prepare(`
          INSERT INTO club_member (customer_id, tenant_id, trade, price_list_id, is_active, joined_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT (customer_id) DO UPDATE SET trade = excluded.trade, price_list_id = excluded.price_list_id,
            is_active = excluded.is_active, updated_at = excluded.updated_at
        `)
        .run(request.customerId, this.#tenantId, trade === '' ? null : trade, request.priceListId, request.isActive ? 1 : 0, now, now);
      this.#deps.audit.record({
        userId: user.id,
        action: 'club.member_saved',
        entity: 'customer',
        entityId: request.customerId,
        detail: `${request.isActive ? 'member' : 'left the club'}, trade ${trade === '' ? 'none' : trade}, list ${request.priceListId ?? 'public'}; approved by ${approval.ownerId}`,
      });
    });
    return { status: 'saved', value: this.memberOf(request.customerId)! };
  }

  /**
   * Prices a product for a customer: the list of an active member, never below the cost nor above the public price.
   *
   * @param customerId the customer of the sale
   * @param product the product with its public price
   * @returns the price with VAT in ten-thousandths, or null when the customer pays the public price
   */
  listPrice(customerId: string, product: PricedProduct): number | null {
    const list = this.#activeListOf(customerId);
    if (list === null || product.id === MISC_PRODUCT_ID) {
      return null;
    }
    const special = this.#item.get(this.#tenantId, list.id, product.id) as { unit_price_e4: number } | undefined;
    const cost = this.#productCost.get(this.#tenantId, product.id) as ProductCostRow | undefined;
    const price = listUnitPriceE4({
      publicPriceE4: product.unitPriceE4,
      discountBp: list.discountBp,
      specialPriceE4: special?.unit_price_e4 ?? null,
      floorPriceE4: costFloorPriceE4(cost?.cost_e6 ?? null, product.taxRate),
    });
    return price === product.unitPriceE4 ? null : price;
  }

  /**
   * Prices some products for a customer, for the sale screen. The main process prices the sale again when it is saved.
   *
   * @param customerId the customer attached to the sale
   * @param productIds the products of the sale
   * @returns the list and the prices that differ from the public one, or null when the customer pays the public price
   */
  pricesFor(customerId: string, productIds: readonly string[]): CustomerPrices | null {
    const list = this.#activeListOf(customerId);
    if (list === null) {
      return null;
    }
    const prices: Record<string, number> = {};
    for (const productId of new Set(productIds)) {
      const product = this.#productCost.get(this.#tenantId, productId) as ProductCostRow | undefined;
      if (product === undefined) {
        continue;
      }
      const price = this.listPrice(customerId, { id: productId, unitPriceE4: product.unit_price_e4, taxRate: taxRateOf(product.tax_factor, product.tax_rate_bp) });
      if (price !== null) {
        prices[productId] = price;
      }
    }
    return { priceListName: list.name, prices };
  }

  /**
   * Reads the points of a customer, after writing down any lot that expired.
   *
   * @param customerId the customer
   * @returns the membership, the balance, what it is worth and every movement, newest first
   */
  summary(customerId: string): LoyaltySummary {
    this.sweepExpired(customerId);
    const rows = this.#entryRows(customerId);
    let running = 0;
    const entries = rows.map((row) => {
      running += row.points;
      return { ...toEntry(row), balancePoints: running };
    });
    return {
      customerId,
      member: this.memberOf(customerId),
      balancePoints: running,
      balanceValueCents: Math.max(running, 0) * this.settings().pointValueCents,
      entries: entries.reverse(),
    };
  }

  /**
   * Writes an expire for every lot of a customer that reached its date with points left. Each lot expires once, even if
   * another register already wrote it: the ledger refuses a second one and it is skipped.
   *
   * @param customerId the customer
   * @returns the points that expired now
   */
  sweepExpired(customerId: string): number {
    const due = readLedger(this.#entryRows(customerId).map(toEntry), this.#nowIso()).dueExpiries;
    if (due.length === 0) {
      return 0;
    }
    return this.#store.transaction(() => {
      let expired = 0;
      for (const lot of due) {
        const known = this.#store.prepare("SELECT 1 FROM loyalty_entry WHERE tenant_id = ? AND kind = 'expire' AND lot_id = ?").get(this.#tenantId, lot.lotId);
        if (known === undefined) {
          this.#append({ customerId, kind: 'expire', points: -lot.points, occurredAt: lot.expiresAt, lotId: lot.lotId });
          expired += lot.points;
        }
      }
      return expired;
    });
  }

  /**
   * Says how much of a pending sale can be paid with points, for the checkout.
   *
   * @param saleId the pending sale
   * @returns the balance, the value of a point and the most, or null when the sale cannot be paid with points
   */
  redeemOptions(saleId: string): RedeemOptions | null {
    const settings = this.settings();
    const sale = this.#saleHead.get(this.#tenantId, saleId) as { customer_id: string | null; total_cents: number } | undefined;
    if (!settings.pointsEnabled || sale === undefined || sale.customer_id === null) {
      return null;
    }
    this.sweepExpired(sale.customer_id);
    const balancePoints = this.#balanceOf(sale.customer_id);
    if (balancePoints <= 0) {
      return null;
    }
    const maxCents = maxRedeemableCents({
      totalCents: sale.total_cents,
      costCents: this.#costOfSale(saleId),
      balancePoints,
      pointValueCents: settings.pointValueCents,
    });
    return { balancePoints, pointValueCents: settings.pointValueCents, maxCents };
  }

  /**
   * Checks the part of a sale paid with points right before it is completed. Nothing awaits between this check and the
   * transaction that writes the redeem, so this register cannot spend the same points twice (ADR 0101).
   *
   * @param saleId the pending sale
   * @param amountCents what the sale pays in points
   * @returns null when it may go on, or why not
   */
  checkRedeem(saleId: string, amountCents: number): PointsRefusal | null {
    const settings = this.settings();
    const sale = this.#saleHead.get(this.#tenantId, saleId) as { customer_id: string | null; total_cents: number } | undefined;
    if (sale === undefined || sale.customer_id === null) {
      return { status: 'points_refused', reason: 'no_customer', balancePoints: 0, maxCents: 0 };
    }
    if (!settings.pointsEnabled) {
      return { status: 'points_refused', reason: 'disabled', balancePoints: 0, maxCents: 0 };
    }
    this.sweepExpired(sale.customer_id);
    const balancePoints = this.#balanceOf(sale.customer_id);
    const maxCents = maxRedeemableCents({
      totalCents: sale.total_cents,
      costCents: this.#costOfSale(saleId),
      balancePoints,
      pointValueCents: settings.pointValueCents,
    });
    if (amountCents % settings.pointValueCents !== 0) {
      return { status: 'points_refused', reason: 'not_whole_points', balancePoints, maxCents };
    }
    if (amountCents > balancePoints * settings.pointValueCents) {
      return { status: 'points_refused', reason: 'over_balance', balancePoints, maxCents };
    }
    if (amountCents > maxCents) {
      return { status: 'points_refused', reason: 'below_cost', balancePoints, maxCents };
    }
    return null;
  }

  /**
   * Writes what a sale does to the points: the redeem of a part paid with points and the earn of a member. The sale store
   * calls it inside the transaction that completes the sale, after the payments are written.
   *
   * @param saleId the sale being completed
   * @param payments what it was paid with
   * @param completedAt when
   */
  onSaleCompleted(saleId: string, payments: readonly PaidPart[], completedAt: string): void {
    const sale = this.#saleHead.get(this.#tenantId, saleId) as { customer_id: string | null; total_cents: number } | undefined;
    if (sale === undefined || sale.customer_id === null) {
      return;
    }
    const customerId = sale.customer_id;
    const settings = this.settings();
    const pointsCents = payments.filter(({ method }) => method === 'points').reduce((sum, { amountCents }) => sum + amountCents, 0);
    if (pointsCents > 0) {
      this.#append({
        customerId,
        kind: 'redeem',
        points: -(pointsCents / settings.pointValueCents),
        occurredAt: completedAt,
        saleId,
        valueCents: settings.pointValueCents,
      });
    }
    const member = this.#member.get(this.#tenantId, customerId) as MemberRow | undefined;
    if (member === undefined || member.is_active !== 1) {
      return;
    }
    const lines = this.#saleLines.all(this.#tenantId, saleId) as unknown as SaleLineRow[];
    let eligibleCents = 0;
    let regularTotalCents = 0;
    const lineEarnings: { id: string; earns: boolean }[] = [];
    for (const line of lines) {
      const isMiscellaneous = line.product_id === MISC_PRODUCT_ID;
      const product = isMiscellaneous ? undefined : (this.#productCost.get(this.#tenantId, line.product_id) as ProductCostRow | undefined);
      const taxRate = taxRateOf(line.tax_factor, line.tax_rate_bp);
      const earns = lineEarns(
        { lineTotalCents: line.line_total_cents, unitPriceE4: line.unit_price_e4, taxRate, unitCostE6: product?.cost_e6 ?? null, isMiscellaneous },
        settings.marginFloorBp,
      );
      lineEarnings.push({ id: line.id, earns });
      if (earns) {
        eligibleCents += line.line_total_cents;
      }
      const publicPrice = Math.max(product?.unit_price_e4 ?? line.unit_price_e4, line.unit_price_e4);
      regularTotalCents += line.line_total_cents + lineDifferenceCents(publicPrice - line.unit_price_e4, line.quantity_milli);
    }
    const paidNowCents = sale.total_cents - payments.filter(({ method }) => NOT_PAID_NOW.has(method)).reduce((sum, { amountCents }) => sum + amountCents, 0);
    this.#store
      .prepare(`
        INSERT INTO club_sale (sale_id, tenant_id, customer_id, price_list_name, regular_total_cents, total_cents, eligible_cents, paid_now_cents, cents_per_point)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(saleId, this.#tenantId, customerId, member.list_active === 1 ? member.price_list_name : null, regularTotalCents, sale.total_cents, eligibleCents, paidNowCents, settings.centsPerPoint);
    const insertLine = this.#store.prepare('INSERT INTO club_sale_line (sale_line_id, tenant_id, sale_id, earns) VALUES (?, ?, ?, ?)');
    for (const { id, earns } of lineEarnings) {
      insertLine.run(id, this.#tenantId, saleId, earns ? 1 : 0);
    }
    const points = settings.pointsEnabled ? pointsFor(earningCents(eligibleCents, sale.total_cents, paidNowCents), settings.centsPerPoint) : 0;
    if (points > 0) {
      this.#append({ customerId, kind: 'earn', points, occurredAt: completedAt, saleId, expiresAt: this.#expiryFrom(completedAt, settings) });
    }
  }

  /**
   * Writes what a return does to the points: it takes back the points of what came back, and gives back the points of the
   * part refunded in points. The return store calls it inside the transaction that saves the return, after its lines and
   * refunds are written.
   *
   * @param returnId the return
   * @param saleId the sale it belongs to
   * @param occurredAt when
   */
  onReturnRegistered(returnId: string, saleId: string, occurredAt: string): void {
    const sale = this.#saleHead.get(this.#tenantId, saleId) as { customer_id: string | null } | undefined;
    if (sale === undefined || sale.customer_id === null) {
      return;
    }
    const customerId = sale.customer_id;
    const entries = this.#saleEntries.all(this.#tenantId, saleId) as unknown as { kind: LoyaltyEntryKind; points: number; value_cents: number | null }[];
    const sumOf = (...kinds: LoyaltyEntryKind[]): number => entries.filter(({ kind }) => kinds.includes(kind)).reduce((sum, { points }) => sum + points, 0);
    const earning = this.#clubSale.get(this.#tenantId, saleId) as ClubSaleRow | undefined;
    if (earning !== undefined) {
      const { cents } = this.#eligibleRefunded.get(this.#tenantId, saleId) as { cents: number };
      const back = pointsToReverse(
        {
          eligibleCents: earning.eligible_cents,
          totalCents: earning.total_cents,
          paidNowCents: earning.paid_now_cents,
          centsPerPoint: earning.cents_per_point,
          netPoints: sumOf('earn', 'reverse'),
        },
        cents,
      );
      if (back > 0) {
        this.#append({ customerId, kind: 'reverse', points: -back, occurredAt, saleId, returnId });
      }
    }
    const redeem = entries.find(({ kind }) => kind === 'redeem');
    if (redeem !== undefined && redeem.value_cents !== null) {
      const { cents } = this.#refundedInPoints.get(this.#tenantId, saleId) as { cents: number };
      const redeemedPoints = -redeem.points;
      const restore = pointsToRestore(
        { redeemedPoints, redeemedCents: redeemedPoints * redeem.value_cents, restoredPoints: sumOf('restore') },
        cents,
      );
      if (restore > 0) {
        this.#append({
          customerId,
          kind: 'restore',
          points: restore,
          occurredAt,
          saleId,
          returnId,
          valueCents: redeem.value_cents,
          expiresAt: this.#expiryFrom(occurredAt, this.settings()),
        });
      }
    }
  }

  /**
   * Writes the points a payment on account earns: what went on credit earns when it is paid (ADR 0101). The account book
   * calls it inside the transaction that records the payment.
   *
   * @param customerId the customer
   * @param paymentId the payment on account
   * @param amountCents what was paid
   * @param occurredAt when
   */
  onAccountPayment(customerId: string, paymentId: string, amountCents: number, occurredAt: string): void {
    const settings = this.settings();
    const member = this.#member.get(this.#tenantId, customerId) as MemberRow | undefined;
    if (!settings.pointsEnabled || member === undefined || member.is_active !== 1) {
      return;
    }
    const points = pointsFor(amountCents, settings.centsPerPoint);
    if (points > 0) {
      this.#append({ customerId, kind: 'earn', points, occurredAt, accountPaymentId: paymentId, expiresAt: this.#expiryFrom(occurredAt, settings) });
    }
  }

  /**
   * Says what the ticket of a sale shows about the club.
   *
   * @param saleId a completed sale
   * @returns the list, the savings and the points, or null when the sale has nothing of the club
   */
  ticketInfo(saleId: string): ClubTicketInfo | null {
    const head = this.#saleHead.get(this.#tenantId, saleId) as { customer_id: string | null; total_cents: number } | undefined;
    if (head === undefined || head.customer_id === null) {
      return null;
    }
    const clubSale = this.#clubSale.get(this.#tenantId, saleId) as ClubSaleRow | undefined;
    const entries = this.#saleEntries.all(this.#tenantId, saleId) as unknown as { kind: LoyaltyEntryKind; points: number }[];
    if (clubSale === undefined && entries.length === 0) {
      return null;
    }
    const pointsOf = (kind: LoyaltyEntryKind): number => entries.filter((entry) => entry.kind === kind).reduce((sum, { points }) => sum + points, 0);
    return {
      priceListName: clubSale?.price_list_name ?? null,
      savedCents: clubSale === undefined ? 0 : Math.max(clubSale.regular_total_cents - clubSale.total_cents, 0),
      pointsEarned: pointsOf('earn'),
      pointsRedeemed: Math.abs(pointsOf('redeem')),
      balancePoints: this.#balanceOf(head.customer_id),
    };
  }

  /**
   * Builds the club report of the owner (F2-06): the members, what each one bought, the points not yet used and what they
   * are worth, which is what the business owes in points.
   *
   * @returns the report, the members who bought the most first
   */
  report(): ClubReport {
    const customers = (this.#customersWithPoints.all(this.#tenantId) as unknown as { customer_id: string }[]).map(({ customer_id }) => customer_id);
    for (const customerId of customers) {
      this.sweepExpired(customerId);
    }
    const sales = new Map(
      (this.#salesByMember.all(this.#tenantId) as unknown as { customer_id: string; sale_count: number; sales_cents: number }[]).map((row) => [
        row.customer_id,
        row,
      ]),
    );
    const outstandingPoints = customers.reduce((sum, customerId) => sum + Math.max(this.#balanceOf(customerId), 0), 0);
    const members: ClubReportRow[] = this.members()
      .filter(({ isActive }) => isActive)
      .map((member) => ({
        customerId: member.customerId,
        name: member.customerName,
        trade: member.trade,
        priceListName: member.priceListName,
        saleCount: sales.get(member.customerId)?.sale_count ?? 0,
        salesCents: sales.get(member.customerId)?.sales_cents ?? 0,
        balancePoints: this.#balanceOf(member.customerId),
      }))
      .sort((a, b) => b.salesCents - a.salesCents || a.name.localeCompare(b.name));
    return { memberCount: members.length, outstandingPoints, liabilityCents: outstandingPoints * this.settings().pointValueCents, members };
  }

  #approve(user: UserSummary, ownerPin: string | undefined, deniedAction: string, entity: string, entityId: string, deniedDetail: string) {
    return this.#deps.gate.authorize({ user, ownerPin, deniedAction, entity, entityId, deniedDetail });
  }

  #activeListOf(customerId: string): { id: string; name: string; discountBp: number } | null {
    const member = this.#member.get(this.#tenantId, customerId) as MemberRow | undefined;
    if (member === undefined || member.is_active !== 1 || member.price_list_id === null || member.list_active !== 1) {
      return null;
    }
    return { id: member.price_list_id, name: member.price_list_name!, discountBp: member.discount_bp! };
  }

  #toList(row: PriceListRow): PriceList {
    const items = this.#items.all(this.#tenantId, row.id) as unknown as { product_id: string; product_name: string; unit_price_e4: number }[];
    return {
      id: row.id,
      name: row.name,
      discountBp: row.discount_bp,
      isActive: row.is_active === 1,
      specialPrices: items.map((item) => ({ productId: item.product_id, productName: item.product_name, unitPriceE4: item.unit_price_e4 })),
    };
  }

  /** What the goods of a sale cost with VAT, in cents, rounded up; a product with no known cost counts as free. */
  #costOfSale(saleId: string): number {
    let costE6 = 0n;
    for (const line of this.#saleLines.all(this.#tenantId, saleId) as unknown as SaleLineRow[]) {
      if (line.product_id === MISC_PRODUCT_ID) {
        continue;
      }
      const product = this.#productCost.get(this.#tenantId, line.product_id) as ProductCostRow | undefined;
      const floor = costFloorPriceE4(product?.cost_e6 ?? null, taxRateOf(line.tax_factor, line.tax_rate_bp));
      if (floor !== null) {
        costE6 += BigInt(floor) * BigInt(line.quantity_milli);
      }
    }
    // A price in ten-thousandths times thousandths is in ten-millionths of a peso; a cent is 100,000 of them.
    return Number((costE6 + 99_999n) / 100_000n);
  }

  #balanceOf(customerId: string): number {
    return this.#entryRows(customerId).reduce((sum, { points }) => sum + points, 0);
  }

  #entryRows(customerId: string): EntryRow[] {
    return this.#entries.all(this.#tenantId, customerId) as unknown as EntryRow[];
  }

  #expiryFrom(from: string, settings: ClubSettings): string | null {
    return settings.expiryMonths === 0 ? null : addMonths(from, settings.expiryMonths);
  }

  /** Appends one movement and queues it for the core. It must run inside the transaction of the change. */
  #append(entry: NewEntry): void {
    const id = uuidV7();
    const row = {
      expiresAt: entry.expiresAt ?? null,
      lotId: entry.lotId ?? null,
      saleId: entry.saleId ?? null,
      returnId: entry.returnId ?? null,
      accountPaymentId: entry.accountPaymentId ?? null,
      valueCents: entry.valueCents ?? null,
    };
    this.#insertEntry.run(
      id,
      this.#tenantId,
      entry.customerId,
      entry.kind,
      entry.points,
      entry.occurredAt,
      row.expiresAt,
      row.lotId,
      row.saleId,
      row.returnId,
      row.accountPaymentId,
      row.valueCents,
    );
    this.#outbox.enqueue(
      'loyalty_entry.recorded',
      { entryId: id, customerId: entry.customerId, kind: entry.kind, points: entry.points, occurredAt: entry.occurredAt, ...row },
      entry.occurredAt,
    );
  }

  #nowIso(): string {
    return (this.#deps.now?.() ?? new Date()).toISOString();
  }
}

/** What a line would have cost more at the public price, in cents, rounded half up. */
function lineDifferenceCents(differenceE4: number, quantityMilli: number): number {
  if (differenceE4 <= 0) {
    return 0;
  }
  // Ten-thousandths times thousandths are ten-millionths of a peso; a cent is 100,000 of them.
  return Number((BigInt(differenceE4) * BigInt(quantityMilli) * 2n + 100_000n) / 200_000n);
}

function toMember(row: MemberRow): ClubMember {
  return {
    customerId: row.customer_id,
    customerName: row.customer_name,
    trade: row.trade,
    priceListId: row.price_list_id,
    priceListName: row.price_list_name,
    isActive: row.is_active === 1,
    joinedAt: row.joined_at,
  };
}

function toEntry(row: EntryRow): LoyaltyEntry {
  return {
    id: row.id,
    kind: row.kind,
    points: row.points,
    occurredAt: row.occurred_at,
    expiresAt: row.expires_at,
    lotId: row.lot_id,
    saleFolio: row.folio,
  };
}
