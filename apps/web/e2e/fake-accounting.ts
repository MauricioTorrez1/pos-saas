/**
 * The accounting endpoints of the core (`/accounting`, F5-12 to F5-14), in memory, for the Playwright tests. It keeps
 * the contract the panel relies on: only the owner, a pending cut that «Generar pendientes» turns into one entry, an
 * unbalanced entry refused (422), a reversal made once (409 the second time), the RFC check, and the files. The
 * accounting itself (mapping, balance, VAT) is the core's own, tested by AccountingApiTest.
 */
import type { CoreContext } from './fake-core.ts';
import type { IncomingMessage } from 'node:http';

/** A context that can also answer with a file. */
export interface AccountingContext extends CoreContext {
  sendFile: (status: number, contentType: string, fileName: string, body: string) => void;
}

interface Account {
  id: string;
  number: string;
  name: string;
  satCode: string;
  level: 1 | 2;
  parentId: string | null;
  type: string;
  nature: 'D' | 'A';
  systemKey: string | null;
  active: boolean;
}

interface Line {
  number: number;
  accountId: string;
  accountNumber: string;
  accountName: string;
  satCode: string;
  debitCents: number;
  creditCents: number;
  description: string | null;
}

interface Entry {
  id: string;
  number: number;
  date: string;
  kind: string;
  source: string;
  sourceId: string | null;
  description: string;
  note: string | null;
  reversesEntryId: string | null;
  reversedByEntryId: string | null;
  createdBy: string | null;
  createdAt: string;
  totalCents: number;
  lines: Line[];
}

const SEED: Omit<Account, 'id'>[] = [
  { number: '101', name: 'Caja', satCode: '101', level: 1, parentId: null, type: 'ASSET', nature: 'D', systemKey: null, active: true },
  { number: '101.01', name: 'Caja y efectivo', satCode: '101.01', level: 2, parentId: null, type: 'ASSET', nature: 'D', systemKey: 'cash', active: true },
  { number: '102.01', name: 'Bancos nacionales', satCode: '102.01', level: 2, parentId: null, type: 'ASSET', nature: 'D', systemKey: 'banks', active: true },
  { number: '208.01', name: 'IVA trasladado cobrado', satCode: '208.01', level: 2, parentId: null, type: 'LIABILITY', nature: 'A', systemKey: 'vat_collected', active: true },
  { number: '401.01', name: 'Ventas tasa general', satCode: '401.01', level: 2, parentId: null, type: 'REVENUE', nature: 'A', systemKey: 'sales_general', active: true },
  { number: '601.84', name: 'Otros gastos generales', satCode: '601.84', level: 2, parentId: null, type: 'EXPENSE', nature: 'D', systemKey: 'other_expenses', active: true },
];

const accounts = new Map<string, Account>();
const entries = new Map<string, Entry>();
let rfc: string | null = null;
let cutPending = true;
let sequence = 0;

function nextId(): string {
  sequence += 1;
  return `0192f3a4-7b1c-7e2d-8a3f-${String(sequence).padStart(12, '0')}`;
}

/** Forgets every entry and the RFC; the chart is seeded again and one cut waits for its entry. */
export function resetAccounting(): void {
  accounts.clear();
  entries.clear();
  rfc = null;
  cutPending = true;
  sequence = 0;
  SEED.forEach((account) => {
    const id = nextId();
    accounts.set(id, { ...account, id });
  });
}
resetAccounting();

function accountBy(number: string): Account {
  return [...accounts.values()].find((account) => account.number === number)!;
}

function line(number: number, account: Account, debitCents: number, creditCents: number, description: string | null): Line {
  return { number, accountId: account.id, accountNumber: account.number, accountName: account.name, satCode: account.satCode,
    debitCents, creditCents, description };
}

function store(draft: Omit<Entry, 'id' | 'number' | 'createdAt' | 'totalCents' | 'reversedByEntryId' | 'createdBy'>): Entry {
  const entry: Entry = {
    ...draft,
    id: nextId(),
    number: entries.size + 1,
    createdAt: new Date().toISOString(),
    createdBy: null,
    reversedByEntryId: null,
    totalCents: draft.lines.reduce((sum, item) => sum + item.debitCents, 0),
  };
  entries.set(entry.id, entry);
  return entry;
}

/** Today in Mexico City, so the entry falls in the period the panel shows by default. */
function today(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Mexico_City' }).format(new Date());
}

function generate(): number {
  if (!cutPending) {
    return 0;
  }
  cutPending = false;
  store({
    date: today(), kind: 'income', source: 'cash_cut', sourceId: nextId(), description: 'Corte de caja',
    note: null, reversesEntryId: null,
    lines: [
      line(1, accountBy('101.01'), 116_000, 0, 'Ventas en efectivo'),
      line(2, accountBy('401.01'), 0, 100_000, 'Ventas tasa general'),
      line(3, accountBy('208.01'), 0, 16_000, 'IVA cobrado'),
    ],
  });
  return 1;
}

async function record(context: CoreContext): Promise<void> {
  const body = JSON.parse(await context.readBody()) as {
    date: string; kind: string; description: string;
    lines: { accountId: string; debitCents: number | null; creditCents: number | null; description: string | null }[];
  };
  const debits = body.lines.reduce((sum, item) => sum + (item.debitCents ?? 0), 0);
  const credits = body.lines.reduce((sum, item) => sum + (item.creditCents ?? 0), 0);
  if (body.lines.length < 2 || debits !== credits || body.lines.some((item) => !accounts.has(item.accountId))) {
    context.send(422, { code: 'invalid_request', detail: 'The entry does not balance.' });
    return;
  }
  const entry = store({
    date: body.date, kind: body.kind, source: 'manual', sourceId: null, description: body.description, note: null, reversesEntryId: null,
    lines: body.lines.map((item, index) =>
      line(index + 1, accounts.get(item.accountId)!, item.debitCents ?? 0, item.creditCents ?? 0, item.description)),
  });
  context.send(201, entry);
}

async function reverse(context: CoreContext, id: string): Promise<void> {
  const original = entries.get(id);
  if (!original) {
    context.send(404, { code: 'not_found' });
    return;
  }
  if (original.reversedByEntryId || original.reversesEntryId) {
    context.send(409, { code: 'already_reversed' });
    return;
  }
  const { reason } = JSON.parse(await context.readBody()) as { reason: string };
  const reversal = store({
    date: original.date, kind: 'journal', source: 'reversal', sourceId: null, description: `Reversa de la póliza ${original.number}`,
    note: reason, reversesEntryId: original.id,
    lines: original.lines.map((item) => ({ ...item, debitCents: item.creditCents, creditCents: item.debitCents })),
  });
  original.reversedByEntryId = reversal.id;
  context.send(201, reversal);
}

function trialBalance(from: string, to: string) {
  const rows = [...accounts.values()]
    .filter((account) => account.level === 2)
    .map((account) => {
      const lines = [...entries.values()].filter((entry) => entry.date >= from && entry.date <= to)
        .flatMap((entry) => entry.lines.filter((item) => item.accountId === account.id));
      const debitCents = lines.reduce((sum, item) => sum + item.debitCents, 0);
      const creditCents = lines.reduce((sum, item) => sum + item.creditCents, 0);
      const closingCents = account.nature === 'D' ? debitCents - creditCents : creditCents - debitCents;
      return { accountId: account.id, number: account.number, name: account.name, satCode: account.satCode, level: 2,
        nature: account.nature, openingCents: 0, debitCents, creditCents, closingCents };
    })
    .filter((row) => row.debitCents !== 0 || row.creditCents !== 0);
  return { from, to, rows, debitCents: rows.reduce((sum, row) => sum + row.debitCents, 0),
    creditCents: rows.reduce((sum, row) => sum + row.creditCents, 0) };
}

function closingOf(balance: ReturnType<typeof trialBalance>, number: string): number {
  return balance.rows.find((row) => row.number === number)?.closingCents ?? 0;
}

function incomeStatement(from: string, to: string) {
  const balance = trialBalance(from, to);
  const sales = closingOf(balance, '401.01');
  const expenses = closingOf(balance, '601.84');
  const share = (cents: number) => (sales > 0 ? Math.round((cents * 10_000) / sales) : null);
  const total = (cents: number) => ({ cents, shareBp: share(cents) });
  const empty = { total: total(0), accounts: [] };
  return {
    from, to,
    revenue: { total: total(sales), accounts: sales ? [{ number: '401.01', name: 'Ventas tasa general', satCode: '401.01', cents: sales }] : [] },
    deductions: empty, netSales: total(sales), costOfSales: empty, grossProfit: total(sales),
    expenses: { total: total(expenses), accounts: expenses ? [{ number: '601.84', name: 'Otros gastos generales', satCode: '601.84', cents: expenses }] : [] },
    operatingProfit: total(sales - expenses), financialExpenses: empty, financialIncome: empty, otherExpenses: empty, otherIncome: empty,
    profitBeforeTax: total(sales - expenses),
  };
}

function vatSummary(from: string, to: string) {
  const balance = trialBalance(from, to);
  const sales = closingOf(balance, '401.01');
  const collected = closingOf(balance, '208.01');
  return {
    from, to,
    bases: [
      { rate: '16 %', salesCents: sales, returnsCents: 0, netCents: sales },
      { rate: '8 % (zona fronteriza norte)', salesCents: 0, returnsCents: 0, netCents: 0 },
      { rate: '0 %', salesCents: 0, returnsCents: 0, netCents: 0 },
      { rate: 'Exentas', salesCents: 0, returnsCents: 0, netCents: 0 },
    ],
    collectedCents: collected, uncollectedCents: 0, uncollectedBalanceCents: 0, creditablePaidCents: 0, creditablePendingCents: 0,
    payableCents: collected,
  };
}

function exportFile(context: AccountingContext, file: string, url: URL): void {
  if (file.endsWith('.xml')) {
    if (!rfc) {
      context.send(422, { code: 'invalid_request', detail: 'Capture the RFC first.' });
      return;
    }
    const month = url.searchParams.get('month') ?? '';
    context.sendFile(200, 'application/xml', `${rfc}${month.replace('-', '')}${file === 'catalog.xml' ? 'CT' : 'BN'}.xml`,
      `<?xml version="1.0" encoding="UTF-8"?><e2e RFC="${rfc}"/>`);
    return;
  }
  const lines = [...entries.values()].flatMap((entry) =>
    entry.lines.map((item) => `${entry.number},${entry.date},${item.accountNumber},${item.debitCents / 100},${item.creditCents / 100}`));
  context.sendFile(200, 'text/csv; charset=UTF-8', `${file.replace('.csv', '')}_${url.searchParams.get('from')}.csv`,
    `\uFEFFpoliza,fecha,cuenta,cargo,abono\r\n${lines.join('\r\n')}\r\n`);
}

/**
 * Serves the accounting endpoints the panel calls.
 *
 * @returns `true` if it handled the request.
 */
export async function handleAccounting(request: IncomingMessage, url: URL, context: AccountingContext): Promise<boolean> {
  if (!url.pathname.startsWith('/accounting/')) {
    return false;
  }
  if (context.role === null) {
    context.send(401);
    return true;
  }
  if (context.role !== 'owner') {
    context.send(403, { detail: 'Forbidden' });
    return true;
  }
  const path = url.pathname;
  const method = request.method ?? 'GET';
  const from = url.searchParams.get('from') ?? '';
  const to = url.searchParams.get('to') ?? '';
  const one = /^\/accounting\/entries\/([0-9a-f-]{36})$/.exec(path);
  const reversed = /^\/accounting\/entries\/([0-9a-f-]{36})\/reverse$/.exec(path);
  const exported = /^\/accounting\/export\/([a-z-]+\.(csv|xml))$/.exec(path);
  if (path === '/accounting/accounts' && method === 'GET') {
    context.send(200, [...accounts.values()].sort((a, b) => a.number.localeCompare(b.number)));
  } else if (path === '/accounting/sat-codes' && method === 'GET') {
    context.send(200, [{ code: '601.45', level: 2, name: 'Arrendamiento' }]);
  } else if (path === '/accounting/entries' && method === 'GET') {
    context.send(200, [...entries.values()].filter((entry) => entry.date >= from && entry.date <= to));
  } else if (path === '/accounting/entries' && method === 'POST') {
    await record(context);
  } else if (path === '/accounting/entries/generate' && method === 'POST') {
    context.send(200, { created: generate(), failed: 0 });
  } else if (reversed && method === 'POST') {
    await reverse(context, reversed[1] ?? '');
  } else if (one && method === 'GET') {
    const entry = entries.get(one[1] ?? '');
    context.send(entry ? 200 : 404, entry ?? { code: 'not_found' });
  } else if (path === '/accounting/trial-balance') {
    context.send(200, trialBalance(from, to));
  } else if (path === '/accounting/income-statement') {
    context.send(200, incomeStatement(from, to));
  } else if (path === '/accounting/vat-summary') {
    context.send(200, vatSummary(from, to));
  } else if (path === '/accounting/settings' && method === 'GET') {
    context.send(200, rfc ? { rfc } : {});
  } else if (path === '/accounting/settings' && method === 'PUT') {
    const { rfc: typed } = JSON.parse(await context.readBody()) as { rfc?: string };
    const upper = (typed ?? '').toUpperCase();
    if (!/^[A-ZÑ&]{3,4}[0-9]{6}[A-Z0-9]{3}$/.test(upper)) {
      context.send(422, { code: 'invalid_request' });
    } else {
      rfc = upper;
      context.send(200, { rfc });
    }
  } else if (exported && method === 'GET') {
    exportFile(context, exported[1] ?? '', url);
  } else {
    context.send(404);
  }
  return true;
}
