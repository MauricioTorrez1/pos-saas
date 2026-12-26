import { createCoreCaller, type CoreResult } from '../catalog/core-api';
import type { PanelConfig } from '../config';

/** An account of the chart, as `GET /accounting/accounts` returns it (ADR 0150). */
export interface LedgerAccount {
  id: string;
  number: string;
  name: string;
  /** The SAT grouping code (código agrupador) it reports under. */
  satCode: string;
  /** 1 groups accounts; only level 2 takes entries. */
  level: 1 | 2;
  parentId: string | null;
  type: string;
  /** `D` for debit (deudora), `A` for credit (acreedora). */
  nature: 'D' | 'A';
  /** Set on the accounts the automatic entries use. */
  systemKey: string | null;
  active: boolean;
}

/** A code of the SAT catalog (Anexo 24). */
export interface SatCode {
  code: string;
  level: number;
  name: string;
}

/** One line of an entry. */
export interface JournalLine {
  number: number;
  accountId: string;
  accountNumber: string;
  accountName: string;
  satCode: string;
  debitCents: number;
  creditCents: number;
  description: string | null;
}

/** An entry (póliza) with its lines. */
export interface JournalEntry {
  id: string;
  number: number;
  date: string;
  kind: 'income' | 'expense' | 'journal';
  source: string;
  sourceId: string | null;
  description: string;
  note: string | null;
  reversesEntryId: string | null;
  reversedByEntryId: string | null;
  createdBy: string | null;
  createdAt: string;
  totalCents: number;
  lines: JournalLine[];
}

/** An entry the owner types. Amounts are in cents; each line has one side only. */
export interface ManualEntry {
  date: string;
  kind: JournalEntry['kind'];
  description: string;
  lines: { accountId: string; debitCents: number | null; creditCents: number | null; description: string | null }[];
}

/** One row of the trial balance (balanza de comprobación). */
export interface TrialBalanceRow {
  accountId: string;
  number: string;
  name: string;
  satCode: string;
  level: number;
  nature: 'D' | 'A';
  openingCents: number;
  debitCents: number;
  creditCents: number;
  closingCents: number;
}

/** The trial balance of a range of days. */
export interface TrialBalance {
  from: string;
  to: string;
  rows: TrialBalanceRow[];
  debitCents: number;
  creditCents: number;
}

/** An amount and its share of net sales, in basis points (`null` without sales). */
export interface StatementTotal {
  cents: number;
  shareBp: number | null;
}

/** A section of the income statement with the accounts that make it. */
export interface StatementSection {
  total: StatementTotal;
  accounts: { number: string; name: string; satCode: string; cents: number }[];
}

/** The income statement (estado de resultados) of a range of days. */
export interface IncomeStatement {
  from: string;
  to: string;
  revenue: StatementSection;
  deductions: StatementSection;
  netSales: StatementTotal;
  costOfSales: StatementSection;
  grossProfit: StatementTotal;
  expenses: StatementSection;
  operatingProfit: StatementTotal;
  financialExpenses: StatementSection;
  financialIncome: StatementSection;
  otherExpenses: StatementSection;
  otherIncome: StatementSection;
  profitBeforeTax: StatementTotal;
}

/** The VAT of a range of days (resumen de IVA). */
export interface VatSummary {
  from: string;
  to: string;
  bases: { rate: string; salesCents: number; returnsCents: number; netCents: number }[];
  collectedCents: number;
  uncollectedCents: number;
  uncollectedBalanceCents: number;
  creditablePaidCents: number;
  creditablePendingCents: number;
  payableCents: number;
}

/** The files the accountant can download. */
export const EXPORT_FILES = ['entries.csv', 'trial-balance.csv', 'vat-summary.csv', 'catalog.xml', 'trial-balance.xml'] as const;

/** One of {@link EXPORT_FILES}. */
export type ExportFile = (typeof EXPORT_FILES)[number];

/** A downloaded file, or why it could not be made. */
export type ExportResult =
  | { ok: true; body: ArrayBuffer; contentType: string; fileName: string }
  | { ok: false; status: number; detail: string | null };

/** A client of the accounting endpoints bound to one request's token. Server-side only. */
export interface AccountingApi {
  accounts(): Promise<CoreResult<LedgerAccount[]>>;
  createAccount(number: string, name: string, satCode: string): Promise<CoreResult<LedgerAccount>>;
  changeAccount(id: string, name: string, active: boolean): Promise<CoreResult<LedgerAccount>>;
  satCodes(): Promise<CoreResult<SatCode[]>>;
  entries(from: string, to: string): Promise<CoreResult<JournalEntry[]>>;
  entry(id: string): Promise<CoreResult<JournalEntry>>;
  record(entry: ManualEntry): Promise<CoreResult<JournalEntry>>;
  reverse(id: string, reason: string): Promise<CoreResult<JournalEntry>>;
  generate(): Promise<CoreResult<{ created: number; failed: number }>>;
  trialBalance(from: string, to: string): Promise<CoreResult<TrialBalance>>;
  incomeStatement(from: string, to: string): Promise<CoreResult<IncomeStatement>>;
  vatSummary(from: string, to: string): Promise<CoreResult<VatSummary>>;
  settings(): Promise<CoreResult<{ rfc?: string }>>;
  changeRfc(rfc: string): Promise<CoreResult<{ rfc?: string }>>;
  download(file: ExportFile, query: URLSearchParams): Promise<ExportResult>;
}

const DOWNLOAD_TIMEOUT_MS = 30_000;

function fileNameOf(disposition: string | null, fallback: string): string {
  const match = /filename="([^"]+)"/.exec(disposition ?? '');
  return match?.[1] ?? fallback;
}

/**
 * Creates a client of `/accounting`. Only the owner holds `accounting.manage`, so the core answers 403 to anyone else,
 * whatever the panel shows.
 *
 * @param config - Panel settings; only `coreApiUrl` is used.
 * @param accessToken - Access token of the session.
 * @param fetcher - HTTP client; tests pass a fake.
 */
export function createAccountingApi(config: PanelConfig, accessToken: string, fetcher: typeof fetch = fetch): AccountingApi {
  const call = createCoreCaller(config, accessToken, fetcher);
  const range = (from: string, to: string) => `from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`;
  const entryPath = (id: string) => `/accounting/entries/${encodeURIComponent(id)}`;
  return {
    accounts: () => call<LedgerAccount[]>('/accounting/accounts'),
    createAccount: (number, name, satCode) =>
      call<LedgerAccount>('/accounting/accounts', { method: 'POST', body: JSON.stringify({ number, name, satCode }) }),
    changeAccount: (id, name, active) =>
      call<LedgerAccount>(`/accounting/accounts/${encodeURIComponent(id)}`, {
        method: 'PUT',
        body: JSON.stringify({ name, active }),
      }),
    satCodes: () => call<SatCode[]>('/accounting/sat-codes'),
    entries: (from, to) => call<JournalEntry[]>(`/accounting/entries?${range(from, to)}`),
    entry: (id) => call<JournalEntry>(entryPath(id)),
    record: (entry) => call<JournalEntry>('/accounting/entries', { method: 'POST', body: JSON.stringify(entry) }),
    reverse: (id, reason) => call<JournalEntry>(`${entryPath(id)}/reverse`, { method: 'POST', body: JSON.stringify({ reason }) }),
    generate: () => call<{ created: number; failed: number }>('/accounting/entries/generate', { method: 'POST' }),
    trialBalance: (from, to) => call<TrialBalance>(`/accounting/trial-balance?${range(from, to)}`),
    incomeStatement: (from, to) => call<IncomeStatement>(`/accounting/income-statement?${range(from, to)}`),
    vatSummary: (from, to) => call<VatSummary>(`/accounting/vat-summary?${range(from, to)}`),
    settings: () => call<{ rfc?: string }>('/accounting/settings'),
    changeRfc: (rfc) => call<{ rfc?: string }>('/accounting/settings', { method: 'PUT', body: JSON.stringify({ rfc }) }),
    async download(file, query) {
      try {
        const response = await fetcher(new URL(`/accounting/export/${file}?${query.toString()}`, config.coreApiUrl), {
          headers: { Authorization: `Bearer ${accessToken}` },
          cache: 'no-store',
          signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
        });
        if (!response.ok) {
          const problem = (await response.json().catch(() => ({}))) as { detail?: unknown };
          return { ok: false, status: response.status, detail: typeof problem.detail === 'string' ? problem.detail : null };
        }
        return {
          ok: true,
          body: await response.arrayBuffer(),
          contentType: response.headers.get('Content-Type') ?? 'application/octet-stream',
          fileName: fileNameOf(response.headers.get('Content-Disposition'), file),
        };
      } catch {
        return { ok: false, status: 0, detail: null };
      }
    },
  };
}
