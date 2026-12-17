import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { UserSummary } from '../../shared/auth';
import {
  cutTicketView,
  DEFAULT_CUT_TICKET_SETTINGS,
  isCutTicketSettings,
  CUT_TICKET_CHANNELS,
  type CutReport,
  type CutTicketPreview,
  type CutTicketSettings,
  type PrintCutTicketResult,
  type SaveCutTicketPdfResult,
} from '../../shared/cut-ticket';
import { DEFAULT_TICKET_DESIGN, ticketLineWidth, type TicketDesign } from '../../shared/register-tools';
import { renderParts } from '../checkout/ticket/ticket';
import { DeviceError } from '../hardware/device-error';
import { LocalStore } from '../local-store/local-store';
import { ToolsStore } from '../tools/tools-store';
import { composeCutTicket, formatMargin } from './cut-ticket';
import { cutTicketHtml, registerCutTicketHandlers, ticketLines } from './cut-ticket-ipc';

const OWNER: UserSummary = { id: 'owner-1', name: 'Mauricio', role: 'owner' };
const CASHIER: UserSummary = { id: 'cashier-1', name: 'Ana', role: 'cashier' };

/** A cut as the reader builds it, written by hand so the layout does not depend on the database or the clock. */
const REPORT: CutReport = {
  cutId: '0190a000-0000-7000-8000-000000000042',
  folio: 'C-000042',
  registerCode: 'T1',
  sessionId: '0190a000-1111-7000-8000-000000000001',
  openedBy: 'Ana',
  openedAt: '2026-12-07T14:00:00.000Z',
  cutBy: 'Ana',
  cutAt: '2026-12-08T02:00:00.000Z',
  businessDay: '2026-12-07',
  isSupplementary: false,
  denominations: [
    { valueCents: 50_000, count: 1, amountCents: 50_000 },
    { valueCents: 20_000, count: 1, amountCents: 20_000 },
    { valueCents: 10_000, count: 1, amountCents: 10_000 },
    { valueCents: 2000, count: 1, amountCents: 2000 },
    { valueCents: 1000, count: 1, amountCents: 1000 },
    { valueCents: 200, count: 2, amountCents: 400 },
  ],
  cash: {
    openingFloatCents: 50_000,
    salesCents: 62_640,
    accountPaymentsCents: 5000,
    layawayPaymentsCents: 7000,
    entries: { count: 1, amountCents: 10_000 },
    withdrawals: { count: 1, amountCents: 20_000 },
    supplierPayments: { count: 1, amountCents: 4000 },
    expenses: { count: 1, amountCents: 3000 },
    saleRefundsCents: 23_200,
    layawayRefundsCents: 1000,
  },
  expected: { cashCents: 83_440, cardCents: 11_600, transferCents: 11_600 },
  counted: { cashCents: 83_400, cardCents: 11_600, transferCents: 11_600 },
  reason: 'Faltó cambio para un cliente de la mañana',
  amends: null,
  sales: {
    salesCount: 8,
    grossCents: 109_440,
    grossSubtotalCents: 94_345,
    grossTaxCents: 15_095,
    returns: { count: 2, amountCents: 23_200 },
    netCents: 86_240,
    netSubtotalCents: 74_345,
    netTaxCents: 11_895,
    byMethod: { cashCents: 62_640, cardCents: 11_600, transferCents: 11_600, creditCents: 11_600, layawayCents: 0 },
    averageTicketCents: 13_680,
    lineCount: 8,
    piecesMilli: 6000,
    firstFolio: 'T1-000001',
    lastFolio: 'T1-000008',
    largestSaleCents: 23_200,
  },
  exceptions: {
    unpaidCancelled: { count: 1, amountCents: 11_600 },
    cancelledSales: { count: 1, amountCents: 11_600 },
    droppedSales: { count: 1, amountCents: 5000 },
    priceOverrides: { count: 1, amountCents: 1160 },
    miscLines: { count: 1, amountCents: 11_600 },
  },
  credit: { soldCents: 11_600, collectedCents: 5000 },
  layaways: { paidCents: 7000, refundedCents: 1000 },
  profit: { costOfGoodsCents: 30_000, costOfGoodsWithVatCents: 34_800, grossProfitCents: 34_345, grossProfitWithVatCents: 39_840, marginBp: 5338, productsWithoutCost: 1 },
  topProducts: [
    { name: 'Martillo de uña 16 oz mango de fibra', quantityMilli: 7000, unit: 'piece', amountCents: 79_240 },
    { name: 'Cable calibre 12', quantityMilli: 2500, unit: 'meter', amountCents: 5800 },
  ],
  revision: null,
};

const SUPPLEMENTARY: CutReport = {
  ...REPORT,
  folio: 'C-000043',
  isSupplementary: true,
  amends: {
    cutAt: '2026-12-08T02:00:00.000Z',
    cutBy: 'Mauricio',
    combinedExpected: { cashCents: 95_040, cardCents: 11_600, transferCents: 11_600 },
    combinedCounted: { cashCents: 95_000, cardCents: 11_600, transferCents: 11_600 },
  },
};

const FIXED_MOMENT = (iso: string): string => iso.slice(0, 16).replace('T', ' ');
const PRINTED_AT = '2026-12-08T02:05:00.000Z';

function lines(report: CutReport, design: TicketDesign, view = { isFull: true, showsProfit: true }, isReprint = false): string[] {
  return ticketLines(composeCutTicket(report, design, { businessName: 'Tlapalería Torres', ...view, isReprint, printedAt: PRINTED_AT, formatMoment: FIXED_MOMENT }), design);
}

const PAPER_58: TicketDesign = { ...DEFAULT_TICKET_DESIGN, columns: 32 };
const PAPER_80: TicketDesign = { ...DEFAULT_TICKET_DESIGN, columns: 48, headerLines: ['Av. Juárez 12, Puebla'] };

describe('composeCutTicket', () => {
  it('lays out the full ticket on 58 mm paper', () => {
    expect(lines(REPORT, PAPER_58).join('\n')).toMatchSnapshot();
  });

  it('lays out the full ticket on 80 mm paper', () => {
    expect(lines(REPORT, PAPER_80).join('\n')).toMatchSnapshot();
  });

  it('lays out a supplementary cut with the whole day, as a reprint', () => {
    expect(lines(SUPPLEMENTARY, PAPER_80, { isFull: false, showsProfit: false }, true).join('\n')).toMatchSnapshot();
  });

  it('never prints a line wider than the paper, whatever the paper, font and letter size', () => {
    for (const columns of [32, 42, 48] as const) {
      for (const font of ['a', 'b'] as const) {
        for (const textSize of ['normal', 'tall', 'large'] as const) {
          const design: TicketDesign = { ...DEFAULT_TICKET_DESIGN, columns, font, textSize };
          const width = ticketLineWidth(design);
          for (const line of lines(SUPPLEMENTARY, design)) {
            expect([...line].length, `${line} at ${String(columns)}/${font}/${textSize}`).toBeLessThanOrEqual(width);
          }
        }
      }
    }
  });

  it('keeps cost, profit, indicators and top products off the short ticket', () => {
    const short = lines(REPORT, PAPER_80, { isFull: false, showsProfit: false }).join('\n');
    expect(short).toContain('EFECTIVO EN CAJA');
    expect(short).toContain('Netas con IVA');
    expect(short).not.toContain('UTILIDAD');
    expect(short).not.toContain('MÁS VENDIDOS');
    expect(short).not.toContain('INDICADORES');
  });

  it('keeps cost and profit off the full ticket of a cashier the owner did not allow', () => {
    const full = lines(REPORT, PAPER_80, cutTicketView(DEFAULT_CUT_TICKET_SETTINGS, false)).join('\n');
    expect(full).toContain('MÁS VENDIDOS');
    expect(full).not.toContain('Costo vendido');
    expect(full).not.toContain('Utilidad bruta');
  });

  it('says when the drawer was short, over, or right', () => {
    const over = lines({ ...REPORT, counted: { ...REPORT.counted, cashCents: 83_500 } }, PAPER_80).join('\n');
    const right = lines({ ...REPORT, counted: { ...REPORT.counted, cashCents: 83_440 } }, PAPER_80).join('\n');
    expect(lines(REPORT, PAPER_80).join('\n')).toMatch(/FALTANTE\s+\$0\.40/u);
    expect(over).toMatch(/SOBRANTE\s+\$0\.60/u);
    expect(right).toMatch(/Diferencia\s+CUADRA/u);
  });

  it('says when a cut kept no bills and coins', () => {
    expect(lines({ ...REPORT, denominations: [] }, PAPER_58)).toContain('Sin desglose de billetes');
  });

  it('notes a corrected cut under its title, with who, why and what the original counted (E1-78)', () => {
    const revision = {
      kind: 'correction' as const,
      revisedAt: '2026-12-16T18:00:00.000Z',
      revisedBy: 'Mauricio',
      reason: 'Faltó un billete',
      originalCounted: { cashCents: 73_440, cardCents: 0, transferCents: 0 },
    };
    const corrected = lines({ ...REPORT, revision }, PAPER_80).join('\n');
    expect(corrected).toContain('CORREGIDO');
    expect(corrected).toContain('CORRECCIÓN DEL CORTE');
    expect(corrected).toContain('Motivo: Faltó un billete');
    expect(corrected).toMatch(/Efectivo\s+\$734\.40/u);
    const redone = lines({ ...REPORT, revision: { ...revision, kind: 'redo' } }, PAPER_80).join('\n');
    expect(redone).toContain('ANULADO Y REHECHO');
    expect(lines(REPORT, PAPER_80).join('\n')).not.toContain('CORREGIDO');
  });

  it('turns into one ESC/POS job with one cut, in the font and size of the design', () => {
    const design: TicketDesign = { ...PAPER_58, font: 'b', copies: 3 };
    const bytes = renderParts(() => composeCutTicket(REPORT, design, { businessName: 'Tlapalería', isFull: true, showsProfit: true, isReprint: false, printedAt: PRINTED_AT }), design, 1);
    const hex = Buffer.from(bytes).toString('hex');
    expect(hex.startsWith('1b401b7413')).toBe(true);
    expect(hex).toContain('1b4d01');
    expect(hex.split('1d564200').length - 1).toBe(1);
  });
});

describe('formatMargin', () => {
  it('writes basis points as a percentage with two decimals', () => {
    expect(formatMargin(5338)).toBe('53.38 %');
    expect(formatMargin(-250)).toBe('-2.50 %');
    expect(formatMargin(0)).toBe('0.00 %');
  });
});

describe('cut ticket settings', () => {
  it('accepts only complete settings with allowed values', () => {
    expect(isCutTicketSettings(DEFAULT_CUT_TICKET_SETTINGS)).toBe(true);
    expect(isCutTicketSettings({ printPolicy: 'sometimes', version: 'full', cashierSeesProfit: false })).toBe(false);
    expect(isCutTicketSettings({ printPolicy: 'ask', version: 'full' })).toBe(false);
    expect(isCutTicketSettings(null)).toBe(false);
  });

  it('shows cost and profit to the owner, and to a cashier only when allowed and on the full ticket', () => {
    expect(cutTicketView(DEFAULT_CUT_TICKET_SETTINGS, true)).toEqual({ isFull: true, showsProfit: true });
    expect(cutTicketView(DEFAULT_CUT_TICKET_SETTINGS, false)).toEqual({ isFull: true, showsProfit: false });
    expect(cutTicketView({ ...DEFAULT_CUT_TICKET_SETTINGS, cashierSeesProfit: true }, false)).toEqual({ isFull: true, showsProfit: true });
    expect(cutTicketView({ ...DEFAULT_CUT_TICKET_SETTINGS, version: 'short' }, true)).toEqual({ isFull: false, showsProfit: false });
  });

  describe('in the store', () => {
    let directory: string;
    let store: LocalStore;

    beforeEach(() => {
      directory = mkdtempSync(join(tmpdir(), 'cut-settings-'));
      store = LocalStore.open({ path: join(directory, 'pos.db'), appVersion: '1.0.0' });
    });

    afterEach(() => {
      store.close();
      rmSync(directory, { recursive: true, force: true });
    });

    it('reads the defaults until the owner saves, and what was saved after', () => {
      const tools = new ToolsStore(store, 'tenant-a');
      expect(tools.cutTicketSettings()).toEqual(DEFAULT_CUT_TICKET_SETTINGS);
      tools.saveCutTicketSettings({ printPolicy: 'always', version: 'short', cashierSeesProfit: true });
      expect(tools.cutTicketSettings()).toEqual({ printPolicy: 'always', version: 'short', cashierSeesProfit: true });
    });

    it('falls back to the defaults when the saved value makes no sense', () => {
      store.prepare("INSERT INTO register_setting (tenant_id, name, value) VALUES ('tenant-a', 'cut_ticket', '{\"printPolicy\":\"loud\"}')").run();
      expect(new ToolsStore(store, 'tenant-a').cutTicketSettings()).toEqual(DEFAULT_CUT_TICKET_SETTINGS);
    });
  });
});

describe('registerCutTicketHandlers', () => {
  type Handler = (argument: unknown, user: UserSummary) => unknown;
  let handlers: Map<string, Handler>;
  let settings: CutTicketSettings;
  let printed: Uint8Array[];
  let printLog: { cutId: string; isReprint: boolean }[];
  let isConfigured: boolean;
  let printFails: boolean;
  let written: { path: string; bytes: Buffer }[];
  let pdfHtml: string;

  beforeEach(() => {
    handlers = new Map();
    settings = DEFAULT_CUT_TICKET_SETTINGS;
    printed = [];
    printLog = [];
    isConfigured = true;
    printFails = false;
    written = [];
    pdfHtml = '';
    registerCutTicketHandlers(
      (channel, respond) => handlers.set(channel, respond as Handler),
      (message) => new Error(message),
      {
        reader: { read: (cutId) => (cutId === REPORT.cutId ? REPORT : null), list: () => [] },
        revisions: { detail: () => null, revise: () => ({ status: 'not_found' }) },
        settings: {
          cutTicketSettings: () => settings,
          saveCutTicketSettings: (next) => {
            settings = next;
          },
          ticketDesign: () => PAPER_58,
        },
        printer: {
          isConfigured: () => isConfigured,
          print: async (job) => {
            if (printFails) {
              throw new DeviceError('printer', 'La impresora no tiene papel');
            }
            printed.push(job);
          },
        },
        printLog: {
          timesPrinted: (cutId) => printLog.filter((entry) => entry.cutId === cutId).length,
          record: (cutId, _user, isReprint) => printLog.push({ cutId, isReprint }),
        },
        businessName: () => 'Tlapalería Torres',
        pickSavePath: async () => 'C:\\corte.pdf',
        renderPdf: async (html) => {
          pdfHtml = html;
          return Buffer.from('%PDF');
        },
        writeFile: (path, bytes) => written.push({ path, bytes }),
        now: () => new Date(PRINTED_AT),
      },
    );
  });

  const call = async <Result>(channel: string, argument: unknown, user: UserSummary = OWNER): Promise<Result> => (await handlers.get(channel)!(argument, user)) as Result;

  it('prints the ticket once and says «REIMPRESIÓN» the second time', async () => {
    expect(await call<PrintCutTicketResult>(CUT_TICKET_CHANNELS.print, REPORT.cutId)).toEqual({ status: 'printed' });
    expect(await call<PrintCutTicketResult>(CUT_TICKET_CHANNELS.print, REPORT.cutId)).toEqual({ status: 'printed' });
    expect(printLog).toEqual([
      { cutId: REPORT.cutId, isReprint: false },
      { cutId: REPORT.cutId, isReprint: true },
    ]);
    expect(Buffer.from(printed[0]!).toString('latin1')).not.toContain('REIMPRESI');
    expect(Buffer.from(printed[1]!).toString('latin1')).toContain('REIMPRESI');
  });

  it('answers without printing when there is no printer, no cut, or the printer fails', async () => {
    expect(await call<PrintCutTicketResult>(CUT_TICKET_CHANNELS.print, 'missing')).toEqual({ status: 'not_found' });
    isConfigured = false;
    expect(await call<PrintCutTicketResult>(CUT_TICKET_CHANNELS.print, REPORT.cutId)).toEqual({ status: 'no_printer' });
    isConfigured = true;
    printFails = true;
    expect(await call<PrintCutTicketResult>(CUT_TICKET_CHANNELS.print, REPORT.cutId)).toEqual({ status: 'failed', message: 'La impresora no tiene papel' });
    expect(printLog).toEqual([]);
  });

  it('previews the ticket of the person who asks: a cashier sees no cost unless the owner allows it', async () => {
    const forCashier = await call<CutTicketPreview>(CUT_TICKET_CHANNELS.preview, REPORT.cutId, CASHIER);
    expect(forCashier).toMatchObject({ columns: 32, isFull: true, showsProfit: false });
    expect(forCashier.lines.join('\n')).not.toContain('UTILIDAD');
    const forOwner = await call<CutTicketPreview>(CUT_TICKET_CHANNELS.preview, REPORT.cutId, OWNER);
    expect(forOwner.lines.join('\n')).toContain('UTILIDAD');
    expect(await call<CutTicketPreview | null>(CUT_TICKET_CHANNELS.preview, 'missing')).toBeNull();
  });

  it('lets only the owner change the settings, and only to allowed values', async () => {
    await expect(call(CUT_TICKET_CHANNELS.saveSettings, { printPolicy: 'always', version: 'short', cashierSeesProfit: true }, CASHIER)).rejects.toThrow('Only the owner');
    await expect(call(CUT_TICKET_CHANNELS.saveSettings, { printPolicy: 'loud', version: 'short', cashierSeesProfit: true })).rejects.toThrow(TypeError);
    await call(CUT_TICKET_CHANNELS.saveSettings, { printPolicy: 'always', version: 'short', cashierSeesProfit: true, extra: 1 });
    expect(settings).toEqual({ printPolicy: 'always', version: 'short', cashierSeesProfit: true });
    expect(await call(CUT_TICKET_CHANNELS.getSettings, undefined)).toEqual(settings);
  });

  it('saves the ticket as a PDF with the same lines it prints', async () => {
    expect(await call<SaveCutTicketPdfResult>(CUT_TICKET_CHANNELS.savePdf, REPORT.cutId)).toEqual({ status: 'saved', path: 'C:\\corte.pdf' });
    expect(written).toHaveLength(1);
    expect(pdfHtml).toContain('CORTE DE CAJA');
    expect(pdfHtml).toContain('width:32ch');
  });

  it('escapes what it writes into the PDF page', () => {
    expect(cutTicketHtml(['<b>&"'], 32, 'x')).toContain('&lt;b&gt;&amp;&quot;');
  });
});
