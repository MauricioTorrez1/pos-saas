import type { DatabaseSync } from 'node:sqlite';

import { averageCostE6, type CostedEntry } from '../../reports/average-cost';

/** Every row of one table, with the columns it had when the snapshot was taken. */
export interface TableRecords {
  readonly columns: readonly string[];
  readonly rows: readonly Record<string, unknown>[];
}

/** The figures the owner reads, worked out with plain SQL that every schema since 0.2.11 answers the same way. */
export interface BusinessFigures {
  /** Per business day: the charged sales, their base, their VAT, the returns made that day, and the net. */
  readonly days: Readonly<Record<string, DayFigures>>;
  /** Per cut, by id: what was expected and what was counted, per way of payment. */
  readonly cuts: Readonly<Record<string, CutFigures>>;
  /** Per product, by id: the stock from the ledger, in thousandths of its unit, and its average cost. */
  readonly products: Readonly<Record<string, ProductFigures>>;
  /** The ledger added up by type of movement: how many movements and the quantity they moved. */
  readonly ledger: Readonly<Record<string, { readonly count: number; readonly quantityMilli: number }>>;
  /** The payments of the completed sales, by way of payment. */
  readonly payments: Readonly<Record<string, number>>;
}

export interface DayFigures {
  readonly salesCount: number;
  readonly totalCents: number;
  readonly subtotalCents: number;
  readonly taxCents: number;
  readonly returnsCents: number;
  readonly netCents: number;
}

export interface CutFigures {
  readonly expected: readonly [cash: number, card: number, transfer: number];
  readonly counted: readonly [cash: number, card: number, transfer: number];
}

export interface ProductFigures {
  readonly stockMilli: number;
  readonly averageCostE6: number | null;
}

interface CutRow {
  readonly id: string;
  readonly expected_cash_cents: number;
  readonly expected_card_cents: number;
  readonly expected_transfer_cents: number;
  readonly counted_cash_cents: number;
  readonly counted_card_cents: number;
  readonly counted_transfer_cents: number;
}

/** The tables SQLite and FTS5 keep for themselves: their content follows the tables they index. */
function isInternalTable(name: string): boolean {
  return name.startsWith('sqlite_') || /_(data|idx|content|docsize|config)$/u.test(name);
}

/**
 * Reads every row of every table of the business, so a later reading can tell whether any of them changed.
 *
 * @param db an open database
 * @returns the rows of each table by name, ordered by all their columns so two readings compare row by row
 */
export function snapshotRecords(db: DatabaseSync): Record<string, TableRecords> {
  const tables = db
    .prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND sql NOT LIKE 'CREATE VIRTUAL TABLE%' ORDER BY name")
    .all() as { name: string }[];
  const snapshot: Record<string, TableRecords> = {};
  for (const { name } of tables.filter((table) => !isInternalTable(table.name))) {
    const columns = (db.prepare(`PRAGMA table_info("${name}")`).all() as { name: string }[]).map((column) => column.name);
    snapshot[name] = { columns, rows: readRows(db, name, columns) };
  }
  return snapshot;
}

/**
 * Reads the same columns of a table again, for a table that may have gained columns since.
 *
 * @param db an open database
 * @param table the table
 * @param columns the columns of the earlier reading
 * @returns the rows in the same order as `snapshotRecords`
 */
export function readRows(db: DatabaseSync, table: string, columns: readonly string[]): Record<string, unknown>[] {
  const list = columns.map((column) => `"${column}"`).join(', ');
  const order = columns.map((_, index) => index + 1).join(', ');
  return db.prepare(`SELECT ${list} FROM "${table}" ORDER BY ${order}`).all() as Record<string, unknown>[];
}

/**
 * Works out the figures of the business from the records, with the meaning every release gave them: a sale counts on its
 * business day (the day it captured, or the local day it was charged), the stock is the sum of the ledger, and the average
 * cost weighs every entry that carried a cost.
 *
 * @param db an open database of any release since 0.2.11
 * @returns the figures by day, cut, product and type of movement
 */
export function businessFigures(db: DatabaseSync): BusinessFigures {
  const days: Record<string, DayFigures> = {};
  const saleRows = db
    .prepare(`
      SELECT coalesce(business_day, date(resolved_at, '-6 hours')) AS day, count(*) AS sales, sum(total_cents) AS total,
        sum(subtotal_cents) AS subtotal, sum(tax_cents) AS tax
      FROM sale WHERE status = 'completed' GROUP BY day ORDER BY day
    `)
    .all() as { day: string; sales: number; total: number; subtotal: number; tax: number }[];
  const returnRows = db
    .prepare(`
      SELECT coalesce(s.business_day, date(r.occurred_at, '-6 hours')) AS day, sum(r.total_cents) AS returns
      FROM sale_return r JOIN cash_session s ON s.id = r.cash_session_id GROUP BY day
    `)
    .all() as { day: string; returns: number }[];
  const returnsByDay = new Map(returnRows.map((row) => [row.day, row.returns]));
  for (const row of saleRows) {
    const returnsCents = returnsByDay.get(row.day) ?? 0;
    days[row.day] = {
      salesCount: row.sales,
      totalCents: row.total,
      subtotalCents: row.subtotal,
      taxCents: row.tax,
      returnsCents,
      netCents: row.total - returnsCents,
    };
  }

  const cuts: Record<string, CutFigures> = {};
  const cutRows = db
    .prepare(
      `SELECT id, expected_cash_cents, expected_card_cents, expected_transfer_cents, counted_cash_cents, counted_card_cents, counted_transfer_cents
       FROM cash_cut ORDER BY cut_at`,
    )
    .all() as unknown as CutRow[];
  for (const cut of cutRows) {
    cuts[cut.id] = {
      expected: [cut.expected_cash_cents, cut.expected_card_cents, cut.expected_transfer_cents],
      counted: [cut.counted_cash_cents, cut.counted_card_cents, cut.counted_transfer_cents],
    };
  }

  const products: Record<string, ProductFigures> = {};
  const movements = db.prepare('SELECT product_id, quantity_milli, unit_cost_e6 FROM stock_movement ORDER BY occurred_at, id').all() as {
    product_id: string;
    quantity_milli: number;
    unit_cost_e6: number | null;
  }[];
  for (const { id } of db.prepare('SELECT id FROM product ORDER BY id').all() as { id: string }[]) {
    const own = movements.filter((movement) => movement.product_id === id);
    const costed: CostedEntry[] = [];
    let stockMilli = 0;
    for (const movement of own) {
      if (movement.unit_cost_e6 !== null && movement.quantity_milli > 0) {
        costed.push({ quantityMilli: movement.quantity_milli, unitCostE6: movement.unit_cost_e6, stockBeforeMilli: stockMilli });
      }
      stockMilli += movement.quantity_milli;
    }
    products[id] = { stockMilli, averageCostE6: averageCostE6(costed) };
  }

  const ledger: Record<string, { count: number; quantityMilli: number }> = {};
  for (const row of db.prepare('SELECT type, count(*) AS count, sum(quantity_milli) AS quantity FROM stock_movement GROUP BY type ORDER BY type').all() as {
    type: string;
    count: number;
    quantity: number;
  }[]) {
    ledger[row.type] = { count: row.count, quantityMilli: row.quantity };
  }

  const payments: Record<string, number> = {};
  for (const row of db
    .prepare("SELECT p.method, sum(p.amount_cents) AS amount FROM payment p JOIN sale s ON s.id = p.sale_id WHERE s.status = 'completed' GROUP BY p.method ORDER BY p.method")
    .all() as { method: string; amount: number }[]) {
    payments[row.method] = row.amount;
  }

  return { days, cuts, products, ledger, payments };
}
