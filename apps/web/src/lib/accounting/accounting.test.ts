import { describe, expect, it } from 'vitest';
import type { PanelConfig } from '../config';
import {
  businessToday,
  failureOf,
  failureText,
  formatCents,
  formatShare,
  kindLabel,
  parseMonth,
  parsePeriod,
  periodQuery,
  pesosToCents,
  readEntryForm,
  sourceLabel,
} from './accounting';
import { createAccountingApi } from './accounting-api';

const CASH = '0192f3a4-7b1c-7e2d-8a3f-5c9d1e2b4a01';
const RENT = '0192f3a4-7b1c-7e2d-8a3f-5c9d1e2b4a02';
// 2026-12-01 04:00 UTC is still November 30 in Mexico City.
const LATE_NOVEMBER = new Date('2026-12-01T04:00:00Z');

function entryForm(rows: Record<string, string>[], patch: Record<string, string> = {}): FormData {
  const form = new FormData();
  const fields: Record<string, string> = { date: '2026-12-20', kind: 'expense', description: 'Renta de diciembre', ...patch };
  Object.entries(fields).forEach(([name, value]) => form.set(name, value));
  rows.forEach((row, index) => Object.entries(row).forEach(([name, value]) => form.set(`${name}-${index + 1}`, value)));
  return form;
}

describe('periods', () => {
  it('uses the current month of the business when the URL has no valid range', () => {
    expect(businessToday(LATE_NOVEMBER)).toBe('2026-11-30');
    expect(parsePeriod(undefined, undefined, LATE_NOVEMBER)).toEqual({ from: '2026-11-01', to: '2026-11-30' });
    expect(parsePeriod('2026-12-31', '2026-12-01', LATE_NOVEMBER)).toEqual({ from: '2026-11-01', to: '2026-11-30' });
    expect(parsePeriod('ayer', '2026-12-01', LATE_NOVEMBER).from).toBe('2026-11-01');
  });

  it('keeps a valid range and turns it into a query', () => {
    const period = parsePeriod(['2026-02-01'], '2026-02-28');
    expect(period).toEqual({ from: '2026-02-01', to: '2026-02-28' });
    expect(periodQuery(period)).toBe('from=2026-02-01&to=2026-02-28');
  });

  it('suggests the month before for the SAT files, across a new year', () => {
    expect(parseMonth(undefined, new Date('2027-01-15T18:00:00Z'))).toBe('2026-12');
    expect(parseMonth(undefined, LATE_NOVEMBER)).toBe('2026-10');
    expect(parseMonth('2026-13')).not.toBe('2026-13');
    expect(parseMonth('2026-07')).toBe('2026-07');
  });
});

describe('words and amounts', () => {
  it('formats cents and shares', () => {
    expect(formatCents(124_050)).toBe('$1,240.50');
    expect(formatCents(-300)).toBe('-$3.00');
    expect(formatShare(6667)).toBe('66.67%');
    expect(formatShare(null)).toBe('');
  });

  it('names sources and kinds, and tolerates new ones', () => {
    expect(sourceLabel('cash_cut')).toBe('Corte de caja');
    expect(sourceLabel('layaway')).toBe('layaway');
    expect(kindLabel('income')).toBe('Ingresos');
  });

  it('reads pesos without floating point', () => {
    expect(pesosToCents('1240.5')).toBe(124_050);
    expect(pesosToCents('0.07')).toBe(7);
    expect(pesosToCents(' ')).toBeNull();
    expect(pesosToCents('-5')).toBeUndefined();
    expect(pesosToCents('1,000')).toBeUndefined();
    expect(pesosToCents('1.234')).toBeUndefined();
  });

  it('explains every failure', () => {
    expect(failureOf(409)).toBe('conflict');
    expect(failureOf(0)).toBe('unavailable');
    expect(failureText('forbidden')).toContain('Solo el dueño');
    expect(failureText('nonsense')).toBe(failureText('unknown'));
  });
});

describe('readEntryForm', () => {
  it('reads a balanced entry and skips empty rows', () => {
    const read = readEntryForm(entryForm([{ account: RENT, debit: '5000', memo: 'Local' }, {}, { account: CASH, credit: '5000.00' }]));
    expect(read).toEqual({
      ok: true,
      entry: {
        date: '2026-12-20',
        kind: 'expense',
        description: 'Renta de diciembre',
        lines: [
          { accountId: RENT, debitCents: 500_000, creditCents: null, description: 'Local' },
          { accountId: CASH, debitCents: null, creditCents: 500_000, description: null },
        ],
      },
    });
  });

  it('says why an entry cannot go', () => {
    const problem = (form: FormData) => {
      const read = readEntryForm(form);
      return read.ok ? null : read.problem;
    };
    expect(problem(entryForm([{ account: RENT, debit: '50' }, { account: CASH, credit: '40' }]))).toBe(
      'No cuadra: los cargos suman $50.00 y los abonos $40.00.',
    );
    expect(problem(entryForm([{ account: RENT, debit: '50', credit: '50' }, { account: CASH, credit: '50' }]))).toContain('renglón 1');
    expect(problem(entryForm([{ debit: '50' }, { account: CASH, credit: '50' }]))).toBe('Elige la cuenta del renglón 1.');
    expect(problem(entryForm([{ account: RENT, debit: 'mil' }]))).toContain('no es una cantidad');
    expect(problem(entryForm([{ account: RENT, debit: '50' }]))).toBe('Una póliza lleva al menos dos renglones.');
    expect(problem(entryForm([], { description: ' ' }))).toBe('Escribe el concepto de la póliza.');
    expect(problem(entryForm([], { kind: 'other' }))).toBe('Elige el tipo de póliza.');
  });
});

describe('createAccountingApi', () => {
  const config = { coreApiUrl: new URL('http://core.test') } as PanelConfig;

  it('sends the range and the token, and posts reversals with a reason', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fetcher = (async (url: URL, init: RequestInit) => {
      calls.push({ url: url.toString(), init });
      return new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } });
    }) as unknown as typeof fetch;
    const api = createAccountingApi(config, 'token', fetcher);
    await api.entries('2026-12-01', '2026-12-31');
    await api.reverse(CASH, 'Se capturó dos veces');
    expect(calls[0]?.url).toBe('http://core.test/accounting/entries?from=2026-12-01&to=2026-12-31');
    expect((calls[0]?.init.headers as Record<string, string>).Authorization).toBe('Bearer token');
    expect(calls[1]?.url).toBe(`http://core.test/accounting/entries/${CASH}/reverse`);
    expect(calls[1]?.init.body).toBe('{"reason":"Se capturó dos veces"}');
  });

  it('downloads a file with its name, or says why it could not', async () => {
    const fetcher = (async (url: URL) =>
      url.pathname.endsWith('catalog.xml')
        ? new Response(JSON.stringify({ detail: 'Capture the RFC first.' }), { status: 422 })
        : new Response('\uFEFFpoliza', {
            status: 200,
            headers: { 'Content-Type': 'text/csv', 'Content-Disposition': 'attachment; filename="polizas_2026-12.csv"' },
          })) as unknown as typeof fetch;
    const api = createAccountingApi(config, 'token', fetcher);
    const csv = await api.download('entries.csv', new URLSearchParams({ from: '2026-12-01', to: '2026-12-31' }));
    expect(csv.ok && csv.fileName).toBe('polizas_2026-12.csv');
    expect(await api.download('catalog.xml', new URLSearchParams({ month: '2026-12' }))).toEqual({
      ok: false,
      status: 422,
      detail: 'Capture the RFC first.',
    });
  });
});
