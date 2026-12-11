import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { expectedCut } from '../../../shared/cash';
import { CashSessionStore } from '../../cash/cash-session-store';
import { CutReportReader } from '../../cash/cut-report-reader';
import { StockStore } from '../../inventory/stock-store';
import { DashboardService } from '../../reports/dashboard-service';
import { ToolsStore } from '../../tools/tools-store';
import { LocalStore } from '../local-store';
import { LOCAL_TENANT_ID } from '../local-tenant';
import { MIGRATIONS } from '../migrations';
import { ProductCatalog } from '../product-catalog';
import { buildFieldRegister, FIELD_RELEASES, type FieldRelease } from './field-register';
import { businessFigures, readRows, snapshotRecords, type BusinessFigures, type TableRecords } from './register-snapshot';

const LATEST = MIGRATIONS.length;
const NOW = new Date('2026-12-10T18:00:00.000Z');
const noGate = { authorize: () => ({ status: 'approved' }) } as never;

let directory: string;

beforeAll(() => {
  directory = mkdtempSync(join(tmpdir(), 'upgrade-from-field-'));
});

afterAll(() => {
  rmSync(directory, { recursive: true, force: true });
});

/** Reads the records and figures of a closed database file, without migrating it. */
function readOldDatabase(path: string): { records: Record<string, TableRecords>; figures: BusinessFigures; version: number } {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const { user_version: version } = db.prepare('PRAGMA user_version').get() as { user_version: number };
    return { records: snapshotRecords(db), figures: businessFigures(db), version };
  } finally {
    db.close();
  }
}

/** The rows the update is meant to change: the codes of a given-up product move to their history (E1-62, ADR 0084). */
function rowsKeptAsTheyWere(table: string, rows: readonly Record<string, unknown>[], givenUpIds: ReadonlySet<string>, fromVersion: number) {
  if (table === 'product_barcode' && fromVersion < 27) {
    return rows.filter((row) => !givenUpIds.has(row.product_id as string));
  }
  if (table === 'schema_history') {
    return rows.filter((row) => (row.version as number) <= fromVersion);
  }
  return rows;
}

describe.each(Object.keys(FIELD_RELEASES) as FieldRelease[])('updating a register that ran %s to the latest release', (release) => {
  let path: string;
  let before: ReturnType<typeof readOldDatabase>;
  let store: LocalStore;

  beforeAll(() => {
    path = join(directory, `pos-${release}.db`);
    buildFieldRegister(path, release);
    before = readOldDatabase(path);
    store = LocalStore.open({ path, appVersion: '0.2.28' });
  });

  afterAll(() => {
    store.close();
  });

  it('starts from the schema the release left and reaches the latest one', () => {
    expect(before.version).toBe(FIELD_RELEASES[release]);
    expect((store.prepare('PRAGMA user_version').get() as { user_version: number }).user_version).toBe(LATEST);
    expect(store.prepare('PRAGMA integrity_check').get()).toEqual({ integrity_check: 'ok' });
    expect(store.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  });

  it('leaves a copy of the database exactly as the release had it, to go back to', () => {
    const copies = readdirSync(directory).filter((name) => name.startsWith('pos.before-update-') && name.includes(`-schema${before.version}-`));
    expect(copies).toHaveLength(1);
    expect(readOldDatabase(join(directory, copies[0]!))).toEqual(before);
  });

  it('keeps every row of every table it had, column by column', () => {
    const givenUp = new Set((store.prepare('SELECT id FROM product WHERE is_active = 0').all() as { id: string }[]).map((row) => row.id));
    for (const [table, { columns, rows }] of Object.entries(before.records)) {
      const after = readRows(store as unknown as DatabaseSync, table, columns);
      expect(rowsKeptAsTheyWere(table, after, givenUp, before.version), table).toEqual(rowsKeptAsTheyWere(table, rows, givenUp, before.version));
    }
  });

  it('keeps the sales of each day, the cuts, the stock, the average costs and the ledger', () => {
    const after = businessFigures(store as unknown as DatabaseSync);
    expect(after).toEqual(before.figures);
    // Hand-checked against the records the fixture wrote, so a figure that changed in both readings is still caught.
    expect(after.days['2026-11-09']).toEqual({ salesCount: 2, totalCents: 20_400, subtotalCents: 18_276, taxCents: 2_124, returnsCents: 0, netCents: 20_400 });
    expect(after.days['2026-11-10']).toEqual({ salesCount: 3, totalCents: 53_188, subtotalCents: 46_058, taxCents: 7_130, returnsCents: 18_950, netCents: 34_238 });
    expect(after.days['2026-11-11']).toEqual({ salesCount: 2, totalCents: 60_410, subtotalCents: 52_078, taxCents: 8_332, returnsCents: 0, netCents: 60_410 });
    // Monday's cash: 500 float + 425.88 sold + 200 in - 300 out - 150 expense - 189.50 refund, and 5 pesos short.
    expect(Object.values(after.cuts)).toEqual([
      { expected: [48_638, 5_350, 5_250], counted: [48_138, 5_350, 5_250] },
      { expected: [88_125, 22_285, 0], counted: [88_125, 22_285, 0] },
      { expected: [5_000, 0, 15_400], counted: [5_000, 0, 15_400] },
    ]);
    // Hammers: 10 opening + 6 bought - 2 - 1 - 1 sold + 1 returned, at (10 × 112.50 + 6 × 118) / 16 = 114.5625.
    expect(Object.values(after.products)[0]).toEqual({ stockMilli: 13_000, averageCostE6: 114_562_500 });
    expect(Object.values(after.products)[2]).toEqual({ stockMilli: 19_725, averageCostE6: 27_350_000 });
  });

  it('has the given-up product release its codes, still telling which product had them', () => {
    const catalog = new ProductCatalog(store, LOCAL_TENANT_ID);
    expect(catalog.findByCode('7501206600009')).toBeNull();
    expect(catalog.productIdsThatHadCode('7501206600009')).toHaveLength(1);
    expect(catalog.findByCode('MART16')?.name).toBe('Martillo uña 16 oz Truper');
    expect(catalog.search('martillo', 5).map((product) => product.name)).toEqual(['Martillo uña 16 oz Truper']);
    expect(catalog.search('thinner', 5).map((product) => product.name)).toEqual(['Thinner estándar']);
  });

  it('has the latest release work out the same expected cash, card and transfers each old cut saved', () => {
    const cash = new CashSessionStore(store, LOCAL_TENANT_ID, () => NOW);
    const cuts = store.prepare('SELECT c.id, c.session_id, s.opening_float_cents FROM cash_cut c JOIN cash_session s ON s.id = c.session_id').all() as {
      id: string;
      session_id: string;
      opening_float_cents: number;
    }[];
    expect(cuts).toHaveLength(3);
    for (const cut of cuts) {
      const saved = cash.findCut(cut.id)!;
      const session = { id: cut.session_id, openingFloatCents: cut.opening_float_cents } as Parameters<CashSessionStore['totals']>[0];
      expect(expectedCut(cash.totals(session)), cut.id).toEqual(saved.expected);
    }
  });

  it('reads each old cut on its own day with the sales it had', () => {
    const reader = new CutReportReader(store, LOCAL_TENANT_ID, new DashboardService(store, LOCAL_TENANT_ID, noGate, () => NOW));
    const reports = reader.list().map((summary) => reader.read(summary.cutId)!);
    expect(reports.map((report) => [report.businessDay, report.sales.salesCount, report.sales.grossCents, report.sales.returns.amountCents])).toEqual([
      ['2026-11-09', 2, 20_400, 0],
      ['2026-11-11', 2, 60_410, 0],
      ['2026-11-10', 3, 53_188, 18_950],
    ]);
    expect(reports.find((report) => report.businessDay === '2026-11-10')!.counted.cashCents - reports.find((report) => report.businessDay === '2026-11-10')!.expected.cashCents).toBe(-500);
  });

  it('resumes the session left without its cut on the day it opened, with its sale still waiting', () => {
    const cash = new CashSessionStore(store, LOCAL_TENANT_ID, () => NOW);
    const open = cash.listOpen();
    expect(open.map((session) => [session.sessionDay, session.businessDay, session.openingFloatCents])).toEqual([['2026-11-13', null, 40_000]]);
    expect(cash.findOpen('2026-11-13')?.id).toBe(open[0]!.id);
    expect(cash.pendingSalesCount()).toBe(1);
  });

  it('shows each day in «Resumen» with the same sales and returns', () => {
    const dashboard = new DashboardService(store, LOCAL_TENANT_ID, noGate, () => NOW);
    for (const [day, figures] of Object.entries(before.figures.days)) {
      const { totals } = dashboard.businessView({ period: 'day', date: day, topMetric: 'amount', topLimit: 10 }).summary;
      expect([totals.salesCount, totals.totalCents, totals.returnsCents, totals.netCents], day).toEqual([
        figures.salesCount,
        figures.totalCents,
        figures.returnsCents,
        figures.netCents,
      ]);
    }
  });

  it('gives the latest release the stock of each product from the same ledger', () => {
    const stock = new StockStore(store, LOCAL_TENANT_ID);
    for (const [productId, figures] of Object.entries(before.figures.products)) {
      expect(stock.levelOf(productId), productId).toBe(figures.stockMilli);
    }
  });

  it('keeps the settings the owner tuned: the ticket, the keys and the printer', () => {
    const tools = new ToolsStore(store, LOCAL_TENANT_ID);
    expect(tools.ticketDesign()).toMatchObject({ businessName: 'TLAPALERÍA LA ESPERANZA', columns: 48, printPolicy: 'always', selfInvoiceUrl: '' });
    const keymap = tools.keymap();
    expect([keymap.reprint, keymap.signOut, keymap.checkout]).toEqual(['Shift+F5', 'Shift+F12', 'F12']);
    expect(new Set(Object.values(keymap)).size).toBe(Object.keys(keymap).length);
    expect(tools.printerShare()).toBe('\\\\localhost\\TM-T20');
  });

  it('gives the new tables and columns empty or default values that change no figure', () => {
    expect(store.prepare('SELECT count(*) AS n FROM cash_session WHERE closed_at IS NULL AND session_day IS NULL').get()).toEqual({ n: 0 });
    expect(store.prepare('SELECT count(*) AS n FROM supplier WHERE payment_terms_days <> 0').get()).toEqual({ n: 0 });
    expect(store.prepare('SELECT count(*) AS n FROM loyalty_entry').get()).toEqual({ n: 0 });
    expect(store.prepare('SELECT count(*) AS n FROM layaway').get()).toEqual({ n: 0 });
    if (before.version < 28) {
      expect(store.prepare('SELECT supplier_code, costs_include_vat FROM supplier_catalog_item ORDER BY supplier_code').all()).toEqual([
        { supplier_code: 'DES-PH2', costs_include_vat: 1 },
        { supplier_code: 'MAR-16', costs_include_vat: 1 },
        { supplier_code: 'THW12R', costs_include_vat: 0 },
      ]);
    }
  });
});
