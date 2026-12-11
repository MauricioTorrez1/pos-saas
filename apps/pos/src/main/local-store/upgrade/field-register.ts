import type { DatabaseSync } from 'node:sqlite';

import { lineTotals, quantityOf, saleTotals, taxRateOf, type Unit } from '@pos-saas/money';

import { hashPin } from '../../auth/pin-hasher';
import { momentOnDay } from '../../reports/period';
import { LocalStore } from '../local-store';
import { LOCAL_TENANT_ID } from '../local-tenant';
import { MIGRATIONS } from '../migrations';

/**
 * The schema version each release that reached a store PC stopped at. A register in the field updates from one of these,
 * so the upgrade test starts from each of them (ADR 0105).
 */
export const FIELD_RELEASES = { '0.2.11': 23, '0.2.15': 27, '0.2.24': 35 } as const;

export type FieldRelease = keyof typeof FIELD_RELEASES;

/** The PINs of the people of the fixture, so a person can sign in to a register opened on it by hand. */
export const FIELD_PINS = { owner: '1234', cashier: '5678' } as const;

const TENANT = LOCAL_TENANT_ID;

/** A product of the fixture, as the catalog of a hardware store holds it. */
interface FixtureProduct {
  readonly id: string;
  readonly name: string;
  readonly unit: Unit;
  readonly unitPriceE4: number;
  readonly exempt: boolean;
  readonly unitCostE6: number;
}

interface SaleLineInput {
  readonly product: FixtureProduct;
  readonly quantityMilli: number;
}

interface PaymentInput {
  readonly method: 'cash' | 'transfer' | 'card' | 'card_manual' | 'account';
  readonly amountCents: number;
  readonly reference?: string;
}

interface SessionTotals {
  cashSales: number;
  cardSales: number;
  transferSales: number;
  cashIn: number;
  cashOut: number;
  cashRefunds: number;
  cardRefunds: number;
  transferRefunds: number;
}

interface OpenSession {
  readonly id: string;
  readonly openingFloatCents: number;
  readonly businessDay: string | null;
  readonly totals: SessionTotals;
}

/** A completed sale of the fixture, with the ids its return needs. */
interface RecordedSale {
  readonly id: string;
  readonly lineIds: readonly string[];
  readonly lineTotalsCents: readonly number[];
}

/** Deterministic UUID-shaped ids, so two fixtures built the same way hold the same rows. */
class IdSequence {
  #next = 1;

  /** @returns the next id, shaped like a UUIDv7 */
  take(): string {
    const value = this.#next;
    this.#next += 1;
    return `01930000-0000-7000-8000-${value.toString(16).padStart(12, '0')}`;
  }
}

/** Local time in the store (UTC-6) as an ISO moment in UTC. */
function at(day: string, localTime: string): string {
  return new Date(`${day}T${localTime}:00.000-06:00`).toISOString();
}

/**
 * Writes the records a register keeps after weeks of use, with the statements the release that wrote them used: sales of
 * several days paid in cash, by transfer and by card, a sale cancelled before payment, a return, a capture of a past day
 * (E1-60), a session left without its cut, cuts that balance and one that does not, the stock ledger with costs, price
 * changes, suppliers with their price lists, expenses, missing items and the settings of the ticket and the keys.
 */
class FieldRegisterWriter {
  readonly #db: DatabaseSync;
  readonly #ids = new IdSequence();
  #nextFolio = 1;
  readonly owner: string;
  readonly cashier: string;
  readonly products: Readonly<Record<'hammer' | 'cable' | 'nails' | 'thinner' | 'masks' | 'pliers', FixtureProduct>>;

  constructor(db: DatabaseSync) {
    this.#db = db;
    this.owner = this.#ids.take();
    this.cashier = this.#ids.take();
    this.products = {
      hammer: { id: this.#ids.take(), name: 'Martillo uña 16 oz Truper', unit: 'piece', unitPriceE4: 1_895_000, exempt: false, unitCostE6: 112_500_000 },
      cable: { id: this.#ids.take(), name: 'Cable THW calibre 12 rojo', unit: 'meter', unitPriceE4: 187_500, exempt: false, unitCostE6: 11_200_000 },
      nails: { id: this.#ids.take(), name: 'Clavo estándar 2"', unit: 'kilogram', unitPriceE4: 420_000, exempt: false, unitCostE6: 27_350_000 },
      thinner: { id: this.#ids.take(), name: 'Thinner estándar', unit: 'liter', unitPriceE4: 385_000, exempt: false, unitCostE6: 21_000_000 },
      masks: { id: this.#ids.take(), name: 'Cubrebocas tricapa', unit: 'piece', unitPriceE4: 50_000, exempt: true, unitCostE6: 2_100_000 },
      pliers: { id: this.#ids.take(), name: 'Pinza de electricista vieja', unit: 'piece', unitPriceE4: 990_000, exempt: false, unitCostE6: 60_000_000 },
    };
  }

  /** The people, the look of the register and the settings the owner tuned. */
  writeSetup(): void {
    const insertUser = this.#db.prepare(
      'INSERT INTO app_user (id, tenant_id, name, role, pin_hash, failed_attempts, locked_until, is_active, created_at) VALUES (?, ?, ?, ?, ?, 0, NULL, ?, ?)',
    );
    insertUser.run(this.owner, TENANT, 'Dueño', 'owner', hashPin(FIELD_PINS.owner), 1, at('2026-11-08', '09:00'));
    insertUser.run(this.cashier, TENANT, 'Lupita', 'cashier', hashPin(FIELD_PINS.cashier), 1, at('2026-11-08', '09:05'));
    insertUser.run(this.#ids.take(), TENANT, 'Pedro (ya no trabaja)', 'cashier', hashPin('9999'), 0, at('2026-11-08', '09:10'));

    this.#db
      .prepare('INSERT INTO register_appearance (tenant_id, business_name, accent, text_size, theme, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(TENANT, 'Tlapalería La Esperanza', 'orange', 'large', 'light', at('2026-11-08', '09:20'));

    const setting = this.#db.prepare('INSERT INTO register_setting (tenant_id, name, value) VALUES (?, ?, ?)');
    setting.run(
      TENANT,
      'ticket_design',
      JSON.stringify({
        businessName: 'TLAPALERÍA LA ESPERANZA',
        currency: 'symbol',
        headerLines: ['Av. Juárez 120, Centro', 'Tel. 55 1234 5678'],
        footerLines: ['Gracias por su compra', 'No se aceptan devoluciones de material eléctrico'],
        columns: 48,
        font: 'b',
        textSize: 'normal',
        showUnitPrice: true,
        showTaxBreakdown: true,
        bigTotal: true,
        copies: 1,
        printPolicy: 'always',
      }),
    );
    // The owner moved Reimprimir to Mayús+F5 and Salir to Mayús+F12, two keys the later releases give to new actions.
    setting.run(
      TENANT,
      'keymap',
      JSON.stringify({
        checkout: 'F12',
        misc: 'F2',
        linePrice: 'F7',
        cancelSale: 'Shift+Delete',
        newProduct: 'F5',
        productPanel: 'F10',
        cash: 'F3',
        returns: 'F4',
        salesHistory: 'Shift+F4',
        reprint: 'Shift+F5',
        dashboard: 'F11',
        supplierOrder: 'Shift+F11',
        missingItems: 'Shift+F2',
        admin: 'F1',
        appearance: 'F9',
        settings: 'Shift+F9',
        signOut: 'Shift+F12',
      }),
    );
    setting.run(TENANT, 'printer_share', '\\\\localhost\\TM-T20');
    setting.run(TENANT, 'cash_withdrawal_limit_cents', '300000');
    setting.run(TENANT, 'expense_concepts', JSON.stringify(['Luz', 'Renta', 'Sueldos', 'Fletes']));
    setting.run(TENANT, 'register_id', '01930000-0000-7000-8000-00000000beef');
  }

  /**
   * The catalog with its codes, the opening stock with its costs, a price change and a product given up.
   *
   * @param version the schema version of the release that writes it: from 27 on, giving a product up frees its codes
   */
  writeCatalog(version: number): void {
    const insertProduct = this.#db.prepare(`
      INSERT INTO product (id, tenant_id, name, base_unit, unit_price_e4, tax_factor, tax_rate_bp, is_sample, is_active, unit_cost_e6)
      VALUES (?, ?, ?, ?, ?, ?, ?, 0, 1, ?)
    `);
    const insertCode = this.#db.prepare('INSERT INTO product_barcode (tenant_id, code, product_id) VALUES (?, ?, ?)');
    const codes: Record<keyof FieldRegisterWriter['products'], string[]> = {
      hammer: ['7501206612345', 'MART16'],
      cable: ['7501035910122'],
      nails: ['2000000000021'],
      thinner: ['7501000123456'],
      masks: ['7502223334445'],
      pliers: ['7501206600009'],
    };
    for (const [key, product] of Object.entries(this.products) as [keyof FieldRegisterWriter['products'], FixtureProduct][]) {
      insertProduct.run(
        product.id,
        TENANT,
        product.name,
        product.unit,
        product.unitPriceE4,
        product.exempt ? 'exempt' : 'rate',
        product.exempt ? 0 : 1600,
        product.unitCostE6,
      );
      codes[key].forEach((code) => insertCode.run(TENANT, code, product.id));
      this.#stock(product.id, 'opening_balance', OPENING_STOCK_MILLI[key], product.unitCostE6, 'eleventa_import', `opening-${key}`, at('2026-11-08', '08:00'), null);
    }
    // A second purchase of hammers at a higher cost, so the average cost is not the cost of either entry.
    this.#stock(this.products.hammer.id, 'adjustment', 6_000, 118_000_000, 'adjustment', this.#ids.take(), at('2026-11-09', '12:00'), null);
    this.#stock(this.products.nails.id, 'waste', -350, null, 'waste', this.#ids.take(), at('2026-11-09', '12:10'), null);
    this.#audit(this.owner, 'stock.waste', 'product', this.products.nails.id, 'Clavo estándar 2": -0.350 kilogram, mojado', at('2026-11-09', '12:10'));

    // The owner raised the cable from 17.50 to 18.75 a meter.
    this.#db
      .prepare(
        'INSERT INTO product_price_change (id, tenant_id, product_id, previous_unit_price_e4, new_unit_price_e4, changed_by, authorized_by, occurred_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run(this.#ids.take(), TENANT, this.products.cable.id, 175_000, 187_500, this.owner, this.owner, at('2026-11-09', '09:00'));
    this.#audit(this.owner, 'product.price_change', 'product', this.products.cable.id, 'Cable THW calibre 12 rojo: 175000 -> 187500 ten-thousandths', at('2026-11-09', '09:00'));

    // The pliers were given up from the panel: the product stays for the history. Before 0.2.15 it kept its code.
    const givenUpAt = at('2026-11-09', '13:00');
    this.#db.prepare('UPDATE product SET is_active = 0 WHERE id = ?').run(this.products.pliers.id);
    this.#audit(this.owner, 'product.update', 'product', this.products.pliers.id, 'Pinza de electricista vieja: state active -> inactive; approved by Dueño', givenUpAt);
    if (version >= 27) {
      this.#db.prepare('UPDATE product SET given_up_at = ?, given_up_by = ? WHERE id = ?').run(givenUpAt, this.owner, this.products.pliers.id);
      this.#db
        .prepare('INSERT INTO product_code_history (tenant_id, code, product_id, released_at, released_by) SELECT tenant_id, code, product_id, ?, ? FROM product_barcode WHERE product_id = ?')
        .run(givenUpAt, this.owner, this.products.pliers.id);
      this.#db.prepare('DELETE FROM product_barcode WHERE product_id = ?').run(this.products.pliers.id);
    }
  }

  /** Two suppliers with their codes, minimums, orders and price lists. */
  writePurchasing(): void {
    const truper = this.#ids.take();
    const condumex = this.#ids.take();
    const insertSupplier = this.#db.prepare(
      'INSERT INTO supplier (id, tenant_id, name, contact, notes, is_active, revision, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, 1, ?, ?)',
    );
    insertSupplier.run(truper, TENANT, 'Truper Ferretera del Centro', 'Ramón 55 2222 3333', null, at('2026-11-08', '10:00'), at('2026-11-08', '10:00'));
    insertSupplier.run(condumex, TENANT, 'Distribuidora Eléctrica', null, 'Entrega martes', at('2026-11-08', '10:05'), at('2026-11-08', '10:05'));

    const insertCode = this.#db.prepare(
      'INSERT INTO supplier_product_code (tenant_id, supplier_id, product_id, supplier_code, list_cost_e6, purchase_unit) VALUES (?, ?, ?, ?, ?, ?)',
    );
    insertCode.run(TENANT, truper, this.products.hammer.id, 'MAR-16', 112_500_000, 'pieza');
    insertCode.run(TENANT, condumex, this.products.cable.id, 'THW12R', 1_120_000_000, 'rollo 100 m');

    const insertLevel = this.#db.prepare('INSERT INTO product_reorder_level (tenant_id, product_id, minimum_milli, maximum_milli, updated_at) VALUES (?, ?, ?, ?, ?)');
    insertLevel.run(TENANT, this.products.hammer.id, 4_000, 20_000, at('2026-11-08', '10:10'));
    insertLevel.run(TENANT, this.products.cable.id, 50_000, null, at('2026-11-08', '10:10'));

    const sentOrder = this.#ids.take();
    this.#db
      .prepare(
        `INSERT INTO purchase_order (id, tenant_id, folio, supplier_id, supplier_name, status, notes, created_by, created_at, updated_at, sent_by, sent_at, revision)
         VALUES (?, ?, 1, ?, 'Truper Ferretera del Centro', 'draft', NULL, ?, ?, ?, NULL, NULL, 1)`,
      )
      .run(sentOrder, TENANT, truper, this.owner, at('2026-11-10', '11:00'), at('2026-11-10', '11:00'));
    this.#db
      .prepare(
        `INSERT INTO purchase_order_line (id, tenant_id, order_id, line_number, product_id, description, supplier_code, barcode, unit, quantity_milli, unit_cost_e6, line_total_cents)
         VALUES (?, ?, ?, 1, ?, 'Martillo uña 16 oz Truper', 'MAR-16', '7501206612345', 'piece', 12000, 112500000, 135000)`,
      )
      .run(this.#ids.take(), TENANT, sentOrder, this.products.hammer.id);
    this.#db
      .prepare("UPDATE purchase_order SET status = 'sent', sent_by = ?, sent_at = ?, updated_at = ?, revision = 2 WHERE id = ?")
      .run(this.owner, at('2026-11-10', '11:05'), at('2026-11-10', '11:05'), sentOrder);
    this.#db
      .prepare(
        `INSERT INTO purchase_order (id, tenant_id, folio, supplier_id, supplier_name, status, notes, created_by, created_at, updated_at, sent_by, sent_at, revision)
         VALUES (?, ?, 2, ?, 'Distribuidora Eléctrica', 'draft', 'Ver precio del rollo', ?, ?, ?, NULL, NULL, 1)`,
      )
      .run(this.#ids.take(), TENANT, condumex, this.owner, at('2026-11-12', '17:00'), at('2026-11-12', '17:00'));

    const insertItem = this.#db.prepare(`
      INSERT INTO supplier_catalog_item (id, tenant_id, supplier_id, supplier_code, description, purchase_unit, pieces_per_unit_milli, list_cost_e6,
        product_id, link_origin, list_date, source)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'file')
    `);
    insertItem.run(this.#ids.take(), TENANT, truper, 'MAR-16', 'MARTILLO UÑA CURVA 16 OZ MANGO FIBRA', 'pieza', 1_000, 112_500_000, this.products.hammer.id, 'supplier_code', '2026-11-01');
    insertItem.run(this.#ids.take(), TENANT, truper, 'DES-PH2', 'DESARMADOR PHILLIPS 1/4 X 4"', 'pieza', 1_000, 38_793_103, null, null, '2026-11-01');
    insertItem.run(this.#ids.take(), TENANT, condumex, 'THW12R', 'CABLE THW CAL 12 ROJO ROLLO 100 M', 'rollo', 100_000, 1_120_000_000, this.products.cable.id, 'manual', '2026-11-03');
    this.#db
      .prepare('INSERT INTO supplier_catalog_link (tenant_id, supplier_id, supplier_code, product_id, linked_by, linked_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(TENANT, condumex, 'THW12R', this.products.cable.id, this.owner, at('2026-11-08', '10:30'));
    const insertSettings = this.#db.prepare(
      'INSERT INTO supplier_price_list_settings (tenant_id, supplier_id, column_mapping, costs_include_vat, updated_at) VALUES (?, ?, ?, ?, ?)',
    );
    insertSettings.run(TENANT, truper, JSON.stringify({ code: 'A', description: 'B', cost: 'D' }), 1, at('2026-11-08', '10:20'));
    insertSettings.run(TENANT, condumex, JSON.stringify({ code: 'A', description: 'C', cost: 'E' }), 0, at('2026-11-08', '10:25'));

    const insertMissing = this.#db.prepare(
      'INSERT INTO missing_item_request (id, tenant_id, description, item_key, quantity, notes, recorded_by, recorded_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    );
    insertMissing.run(this.#ids.take(), TENANT, 'Taquete de plástico 1/4', 'taquete de plastico 1/4', 50, null, this.cashier, at('2026-11-10', '12:30'));
    insertMissing.run(this.#ids.take(), TENANT, 'Taquete de plástico 1/4', 'taquete de plastico 1/4', null, 'Otra vez', this.cashier, at('2026-11-11', '16:00'));
    this.#db
      .prepare('INSERT INTO missing_item_status (tenant_id, item_key, status, decided_by, decided_at) VALUES (?, ?, ?, ?, ?)')
      .run(TENANT, 'taquete de plastico 1/4', 'added', this.owner, at('2026-11-12', '09:00'));
  }

  /** Four days of work: three cut, one captured late, and the last one left open without its cut. */
  writeDays(): void {
    const { hammer, cable, nails, thinner, masks } = this.products;

    // Monday: cash, transfer and card; a sale dropped before payment; a return; cash in and out; an expense; a short cut.
    const monday = this.#openSession(this.cashier, at('2026-11-10', '08:30'), 50_000, null);
    const firstSale = this.#sale(monday, this.cashier, at('2026-11-10', '09:15'), [
      { product: hammer, quantityMilli: 2_000 },
      { product: cable, quantityMilli: 2_500 },
    ], (total) => [{ method: 'cash', amountCents: total }]);
    this.#sale(monday, this.cashier, at('2026-11-10', '10:02'), [{ product: nails, quantityMilli: 1_250 }], (total) => [
      { method: 'transfer', amountCents: total, reference: 'SPEI 4471' },
    ]);
    this.#sale(monday, this.cashier, at('2026-11-10', '11:40'), [
      { product: thinner, quantityMilli: 1_000 },
      { product: masks, quantityMilli: 3_000 },
    ], (total) => [{ method: 'card_manual', amountCents: total, reference: '000123' }]);
    this.#droppedSale(monday, this.cashier, at('2026-11-10', '12:05'), [{ product: cable, quantityMilli: 10_000 }]);
    this.#return(monday, firstSale, 0, 1_000, 'cash', at('2026-11-10', '13:20'));
    this.#cashMovement(monday, 'in', 20_000, 'Cambio del banco', this.cashier, null, at('2026-11-10', '09:00'));
    this.#cashMovement(monday, 'out', 30_000, 'Retiro a caja fuerte', this.cashier, this.owner, at('2026-11-10', '14:00'));
    this.#expense(monday, 'Fletes', 15_000, '2026-11-10', at('2026-11-10', '15:00'));
    this.#closeSession(monday, this.cashier, at('2026-11-10', '19:05'), -500, 'Faltaron 5 pesos');

    // Tuesday: a sale split between cash and card, and a cut that balances.
    const tuesday = this.#openSession(this.owner, at('2026-11-11', '08:20'), 50_000, null);
    this.#sale(tuesday, this.owner, at('2026-11-11', '10:30'), [
      { product: hammer, quantityMilli: 1_000 },
      { product: nails, quantityMilli: 3_175 },
    ], (total) => [
      { method: 'cash', amountCents: 10_000 },
      { method: 'card', amountCents: total - 10_000, reference: 'AUT 883421' },
    ]);
    this.#sale(tuesday, this.owner, at('2026-11-11', '17:45'), [{ product: cable, quantityMilli: 15_000 }], (total) => [{ method: 'cash', amountCents: total }]);
    this.#closeSession(tuesday, this.owner, at('2026-11-11', '19:30'), 0, null);

    // Thursday morning the owner captured Sunday's sales from the notebook (E1-60).
    const sunday = this.#openSession(this.owner, at('2026-11-12', '09:00'), 0, '2026-11-09');
    this.#sale(sunday, this.owner, at('2026-11-12', '09:10'), [{ product: masks, quantityMilli: 10_000 }], (total) => [{ method: 'cash', amountCents: total }]);
    this.#sale(sunday, this.owner, at('2026-11-12', '09:12'), [{ product: thinner, quantityMilli: 4_000 }], (total) => [
      { method: 'transfer', amountCents: total, reference: 'SPEI 0091' },
    ]);
    this.#closeSession(sunday, this.owner, at('2026-11-12', '09:20'), 0, null);

    // Friday: the register was closed without the cut, with a sale still waiting for its payment.
    const friday = this.#openSession(this.cashier, at('2026-11-13', '08:45'), 40_000, null);
    this.#sale(friday, this.cashier, at('2026-11-13', '09:30'), [{ product: hammer, quantityMilli: 1_000 }], (total) => [{ method: 'cash', amountCents: total }]);
    this.#sale(friday, this.cashier, at('2026-11-13', '12:00'), [{ product: nails, quantityMilli: 500 }], (total) => [
      { method: 'card_manual', amountCents: total, reference: '000777' },
    ]);
    this.#cashMovement(friday, 'out', 10_000, 'Pago de garrafón', this.cashier, this.owner, at('2026-11-13', '13:00'));
    this.#pendingSale(friday, this.cashier, at('2026-11-13', '18:58'), [{ product: thinner, quantityMilli: 2_000 }]);
    this.#outbox('sale.completed', at('2026-11-13', '12:00'));
  }

  /** A quote (F2-07), which the releases from 0.2.12 on write. */
  writeQuote(): void {
    const quote = this.#ids.take();
    this.#db
      .prepare(
        `INSERT INTO quote (id, tenant_id, folio, idempotency_key, customer_name, customer_phone, notes, valid_until, created_by, created_at, updated_at)
         VALUES (?, ?, 1, ?, 'Ing. Morales', '5512340000', 'Obra calle 5', '2026-11-30', ?, ?, ?)`,
      )
      .run(quote, TENANT, this.#ids.take(), this.owner, at('2026-11-12', '16:00'), at('2026-11-12', '16:00'));
    const amount = lineTotals(this.products.cable.unitPriceE4, quantityOf(100_000, 'meter'), taxRateOf('rate', 1600)).totalCents;
    this.#db
      .prepare(
        `INSERT INTO quote_line (id, tenant_id, quote_id, line_number, product_id, product_name, unit, quantity_milli, unit_price_e4, tax_factor, tax_rate_bp, total_cents)
         VALUES (?, ?, ?, 1, ?, ?, 'meter', 100000, ?, 'rate', 1600, ?)`,
      )
      .run(this.#ids.take(), TENANT, quote, this.products.cable.id, this.products.cable.name, this.products.cable.unitPriceE4, amount);
    this.#db
      .prepare("INSERT INTO quote_status (id, tenant_id, quote_id, sequence, status, sale_id, note, recorded_by, recorded_at) VALUES (?, ?, ?, 1, 'draft', NULL, NULL, ?, ?)")
      .run(this.#ids.take(), TENANT, quote, this.owner, at('2026-11-12', '16:00'));
  }

  /** A customer who bought on credit and paid part of it, which the releases from 0.2.24 on write (F2-04, F2-09). */
  writeCustomerAccount(): void {
    const customer = this.#ids.take();
    this.#db
      .prepare(
        `INSERT INTO customer (id, tenant_id, name, search_text, phone, privacy_notice_version, privacy_accepted_at, privacy_recorded_by, revision, created_at, updated_at, credit_limit_cents)
         VALUES (?, ?, 'Constructora Morales', 'constructora morales', '5512340000', 1, ?, ?, 1, ?, ?, 500000)`,
      )
      .run(customer, TENANT, at('2026-11-13', '10:00'), this.owner, at('2026-11-13', '10:00'), at('2026-11-13', '10:00'));
    const friday = this.#db.prepare('SELECT id, opening_float_cents FROM cash_session WHERE closed_at IS NULL').get() as { id: string; opening_float_cents: number };
    const session: OpenSession = { id: friday.id, openingFloatCents: friday.opening_float_cents, businessDay: null, totals: emptyTotals() };
    this.#sale(session, this.cashier, at('2026-11-13', '10:30'), [{ product: this.products.cable, quantityMilli: 50_000 }], (total) => [{ method: 'account', amountCents: total }], customer);
    this.#db
      .prepare(
        `INSERT INTO account_entry (id, tenant_id, customer_id, kind, amount_cents, occurred_at, sale_id, method, reference, cash_session_id, recorded_by)
         VALUES (?, ?, ?, 'payment', 50000, ?, NULL, 'cash', NULL, ?, ?)`,
      )
      .run(this.#ids.take(), TENANT, customer, at('2026-11-13', '16:00'), friday.id, this.cashier);
  }

  #openSession(openedBy: string, openedAt: string, openingFloatCents: number, businessDay: string | null): OpenSession {
    const id = this.#ids.take();
    this.#db
      .prepare('INSERT INTO cash_session (id, tenant_id, opened_by, opened_at, opening_float_cents, business_day) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, TENANT, openedBy, openedAt, openingFloatCents, businessDay);
    return { id, openingFloatCents, businessDay, totals: emptyTotals() };
  }

  /** Writes the cut the way the release did: what was expected from the session, and what was counted. */
  #closeSession(session: OpenSession, cutBy: string, cutAt: string, cashDifferenceCents: number, reason: string | null): void {
    const { totals } = session;
    const expectedCash = session.openingFloatCents + totals.cashSales + totals.cashIn - totals.cashOut - totals.cashRefunds;
    const expectedCard = totals.cardSales - totals.cardRefunds;
    const expectedTransfer = totals.transferSales - totals.transferRefunds;
    const counted = expectedCash + cashDifferenceCents;
    this.#db
      .prepare(
        `INSERT INTO cash_cut (id, tenant_id, session_id, cut_by, cut_at, expected_cash_cents, counted_cash_cents, expected_card_cents, counted_card_cents,
           expected_transfer_cents, counted_transfer_cents, denominations, reason)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        this.#ids.take(),
        TENANT,
        session.id,
        cutBy,
        cutAt,
        expectedCash,
        counted,
        expectedCard,
        expectedCard,
        expectedTransfer,
        expectedTransfer,
        JSON.stringify(denominationsOf(counted)),
        reason,
      );
    this.#db.prepare('UPDATE cash_session SET closed_by = ?, closed_at = ? WHERE id = ?').run(cutBy, cutAt, session.id);
  }

  /** Rings up a sale and charges it, with its folio and its stock, as the sale store of the release did. */
  #sale(
    session: OpenSession,
    cashierId: string,
    occurredAt: string,
    lines: readonly SaleLineInput[],
    payments: (totalCents: number) => readonly PaymentInput[],
    customerId: string | null = null,
  ): RecordedSale {
    const { id, lineIds, lineTotalsCents, totalCents, businessDay } = this.#insertPending(session, cashierId, occurredAt, lines, customerId);
    const completedAt = new Date(Date.parse(occurredAt) + 45_000).toISOString();
    const insertPayment = this.#db.prepare('INSERT INTO payment (id, tenant_id, sale_id, method, amount_cents, reference, recorded_at) VALUES (?, ?, ?, ?, ?, ?, ?)');
    for (const payment of payments(totalCents)) {
      insertPayment.run(this.#ids.take(), TENANT, id, payment.method, payment.amountCents, payment.reference ?? null, completedAt);
      addPayment(session.totals, payment);
    }
    this.#db.prepare("UPDATE sale SET status = 'completed', resolved_at = ?, folio = ? WHERE id = ?").run(completedAt, this.#nextFolio, id);
    this.#nextFolio += 1;
    lines.forEach((line, index) => {
      this.#stock(line.product.id, 'sale', -line.quantityMilli, null, 'sale_line', lineIds[index]!, completedAt, businessDay);
    });
    this.#outbox('sale.completed', completedAt);
    return { id, lineIds, lineTotalsCents };
  }

  /** A sale dropped before it was paid: it keeps no folio, no payment and no stock. */
  #droppedSale(session: OpenSession, cashierId: string, occurredAt: string, lines: readonly SaleLineInput[]): void {
    const { id } = this.#insertPending(session, cashierId, occurredAt, lines, null);
    this.#db.prepare("UPDATE sale SET status = 'cancelled', resolved_at = ? WHERE id = ?").run(new Date(Date.parse(occurredAt) + 30_000).toISOString(), id);
  }

  /** A sale left waiting for its payment when the register closed. */
  #pendingSale(session: OpenSession, cashierId: string, occurredAt: string, lines: readonly SaleLineInput[]): void {
    this.#insertPending(session, cashierId, occurredAt, lines, null);
  }

  #insertPending(session: OpenSession, cashierId: string, occurredAt: string, lines: readonly SaleLineInput[], customerId: string | null) {
    const id = this.#ids.take();
    const priced = lines.map((line) => {
      const taxRate = line.product.exempt ? taxRateOf('exempt', 0) : taxRateOf('rate', 1600);
      return { ...line, totals: lineTotals(line.product.unitPriceE4, quantityOf(line.quantityMilli, line.product.unit), taxRate) };
    });
    const totals = saleTotals(priced.map((line) => line.totals));
    const businessDay = session.businessDay;
    const businessAt = businessDay === null ? null : new Date(momentOnDay(Date.parse(occurredAt), businessDay)).toISOString();
    const columns = customerId === null ? '' : ', customer_id';
    const values = customerId === null ? '' : ', ?';
    this.#db
      .prepare(
        `INSERT INTO sale (id, tenant_id, idempotency_key, status, subtotal_cents, tax_cents, total_cents, occurred_at, cash_session_id, cashier_id, business_day, business_at${columns})
         VALUES (?, ?, ?, 'pending_payment', ?, ?, ?, ?, ?, ?, ?, ?${values})`,
      )
      .run(
        id,
        TENANT,
        this.#ids.take(),
        totals.subtotalCents,
        totals.taxCents,
        totals.totalCents,
        occurredAt,
        session.id,
        cashierId,
        businessDay,
        businessAt,
        ...(customerId === null ? [] : [customerId]),
      );
    const insertLine = this.#db.prepare(`
      INSERT INTO sale_line (id, tenant_id, sale_id, line_number, product_id, product_name, unit, quantity_milli, unit_price_e4, tax_factor, tax_rate_bp,
        subtotal_cents, tax_cents, line_total_cents)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const lineIds = priced.map((line, index) => {
      const lineId = this.#ids.take();
      insertLine.run(
        lineId,
        TENANT,
        id,
        index + 1,
        line.product.id,
        line.product.name,
        line.product.unit,
        line.quantityMilli,
        line.product.unitPriceE4,
        line.totals.taxRate.factor,
        line.totals.taxRate.rateBp,
        line.totals.subtotalCents,
        line.totals.taxCents,
        line.totals.totalCents,
      );
      return lineId;
    });
    return { id, lineIds, lineTotalsCents: priced.map((line) => line.totals.totalCents), totalCents: totals.totalCents, businessDay };
  }

  /** Gives back part of a line, refunding its share of the line in one way of payment and putting the goods back. */
  #return(session: OpenSession, sale: RecordedSale, lineIndex: number, quantityMilli: number, method: 'cash', occurredAt: string): void {
    const lineId = sale.lineIds[lineIndex]!;
    const { quantity_milli: soldMilli, product_id: productId } = this.#db.prepare('SELECT quantity_milli, product_id FROM sale_line WHERE id = ?').get(lineId) as {
      quantity_milli: number;
      product_id: string;
    };
    const refund = Math.round((sale.lineTotalsCents[lineIndex]! * quantityMilli) / soldMilli);
    const returnId = this.#ids.take();
    this.#db
      .prepare(
        'INSERT INTO sale_return (id, tenant_id, sale_id, cash_session_id, requested_by, authorized_by, reason, total_cents, occurred_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run(returnId, TENANT, sale.id, session.id, this.cashier, this.owner, 'Venía con el mango roto', refund, occurredAt);
    const returnLineId = this.#ids.take();
    this.#db
      .prepare('INSERT INTO sale_return_line (id, tenant_id, return_id, sale_line_id, quantity_milli, refund_cents) VALUES (?, ?, ?, ?, ?, ?)')
      .run(returnLineId, TENANT, returnId, lineId, quantityMilli, refund);
    this.#db
      .prepare('INSERT INTO refund_payment (id, tenant_id, return_id, method, amount_cents, reference) VALUES (?, ?, ?, ?, ?, NULL)')
      .run(this.#ids.take(), TENANT, returnId, method, refund);
    session.totals.cashRefunds += refund;
    this.#stock(productId, 'return', quantityMilli, null, 'return_line', returnLineId, occurredAt, session.businessDay);
    this.#audit(this.owner, 'sale.return', 'sale', sale.id, `returned ${quantityMilli} milli; refund ${refund} cents cash`, occurredAt);
  }

  #cashMovement(session: OpenSession, kind: 'in' | 'out', amountCents: number, reason: string, recordedBy: string, authorizedBy: string | null, recordedAt: string): string {
    const id = this.#ids.take();
    this.#db
      .prepare('INSERT INTO cash_movement (id, tenant_id, session_id, kind, amount_cents, reason, recorded_by, authorized_by, recorded_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, TENANT, session.id, kind, amountCents, reason, recordedBy, authorizedBy, recordedAt);
    if (kind === 'in') {
      session.totals.cashIn += amountCents;
    } else {
      session.totals.cashOut += amountCents;
    }
    return id;
  }

  /** An expense paid from the drawer writes its cash exit with it (E1-56). */
  #expense(session: OpenSession, concept: string, amountCents: number, day: string, recordedAt: string): void {
    const movement = this.#cashMovement(session, 'out', amountCents, `Gasto: ${concept}`, this.owner, this.owner, recordedAt);
    this.#db
      .prepare(
        `INSERT INTO expense (id, tenant_id, concept, amount_cents, expense_day, note, paid_from_drawer, cash_movement_id, recorded_by, authorized_by, recorded_at)
         VALUES (?, ?, ?, ?, ?, NULL, 1, ?, ?, ?, ?)`,
      )
      .run(this.#ids.take(), TENANT, concept, amountCents, day, movement, this.owner, this.owner, recordedAt);
    // Rent paid by transfer does not touch the drawer.
    this.#db
      .prepare(
        `INSERT INTO expense (id, tenant_id, concept, amount_cents, expense_day, note, paid_from_drawer, cash_movement_id, recorded_by, authorized_by, recorded_at)
         VALUES (?, ?, 'Renta', 800000, ?, 'Noviembre', 0, NULL, ?, ?, ?)`,
      )
      .run(this.#ids.take(), TENANT, day, this.owner, this.owner, recordedAt);
  }

  #stock(productId: string, type: string, quantityMilli: number, unitCostE6: number | null, source: string, sourceId: string, occurredAt: string, businessDay: string | null): void {
    this.#db
      .prepare(
        'INSERT INTO stock_movement (id, tenant_id, product_id, type, quantity_milli, unit_cost_e6, source, source_id, occurred_at, business_day) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run(this.#ids.take(), TENANT, productId, type, quantityMilli, unitCostE6, source, sourceId, occurredAt, businessDay);
  }

  #audit(userId: string, action: string, entity: string, entityId: string, detail: string, occurredAt: string): void {
    this.#db
      .prepare('INSERT INTO audit_log (id, tenant_id, user_id, action, entity, entity_id, detail, occurred_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(this.#ids.take(), TENANT, userId, action, entity, entityId, detail, occurredAt);
  }

  #outbox(type: string, occurredAt: string): void {
    this.#db
      .prepare("INSERT INTO sync_outbox (op_id, tenant_id, type, schema_version, occurred_at, payload) VALUES (?, ?, ?, 1, ?, '{}')")
      .run(this.#ids.take(), TENANT, type, occurredAt);
  }
}

/** Stock each product started with, imported from Eleventa. */
const OPENING_STOCK_MILLI = { hammer: 10_000, cable: 300_000, nails: 25_000, thinner: 20_000, masks: 100_000, pliers: 2_000 } as const;

function emptyTotals(): SessionTotals {
  return { cashSales: 0, cardSales: 0, transferSales: 0, cashIn: 0, cashOut: 0, cashRefunds: 0, cardRefunds: 0, transferRefunds: 0 };
}

function addPayment(totals: SessionTotals, payment: PaymentInput): void {
  if (payment.method === 'cash') {
    totals.cashSales += payment.amountCents;
  } else if (payment.method === 'transfer') {
    totals.transferSales += payment.amountCents;
  } else if (payment.method === 'card' || payment.method === 'card_manual') {
    totals.cardSales += payment.amountCents;
  }
}

/** Splits a cash amount into bills and coins, largest first, the way a cashier counts the drawer. */
function denominationsOf(cents: number): Record<number, number> {
  const counts: Record<number, number> = {};
  let left = cents;
  for (const value of [50_000, 20_000, 10_000, 5_000, 2_000, 1_000, 500, 200, 100, 50]) {
    const count = Math.floor(left / value);
    if (count > 0) {
      counts[value] = count;
      left -= count * value;
    }
  }
  if (left > 0) {
    counts[10] = Math.ceil(left / 10);
  }
  return counts;
}

/**
 * Builds the database of a register that ran a release in the field: the schema that release left, and weeks of records
 * written with the statements of that release. The data of each release adds to the one before, so a register that
 * updated through several releases is covered by the latest one.
 *
 * @param path where to write the database, which must not exist
 * @param release the release whose schema and records to write
 */
export function buildFieldRegister(path: string, release: FieldRelease): void {
  const version = FIELD_RELEASES[release];
  const store = LocalStore.open({ path, appVersion: release, migrations: MIGRATIONS.slice(0, version) });
  try {
    store.transaction((connection) => {
      const writer = new FieldRegisterWriter(connection);
      writer.writeSetup();
      writer.writeCatalog(version);
      writer.writePurchasing();
      writer.writeDays();
      if (version >= 24) {
        writer.writeQuote();
      }
      if (version >= 35) {
        writer.writeCustomerAccount();
      }
    });
  } finally {
    store.close();
  }
}
