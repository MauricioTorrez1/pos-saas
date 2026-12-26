import type { JournalEntry, ManualEntry } from './accounting-api';

const ZONE = 'America/Mexico_City';
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const ISO_MONTH = /^\d{4}-\d{2}$/;
const PESOS = /^\d{1,9}(\.\d{1,2})?$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** How many line rows the manual entry form shows. */
export const ENTRY_FORM_LINES = 6;

/** A range of days, both included, as ISO dates. */
export interface Period {
  from: string;
  to: string;
}

/** The kinds of entry with the words of the screen (póliza de ingresos, egresos o diario). */
export const ENTRY_KINDS: readonly { kind: JournalEntry['kind']; label: string }[] = [
  { kind: 'income', label: 'Ingresos' },
  { kind: 'expense', label: 'Egresos' },
  { kind: 'journal', label: 'Diario' },
];

const SOURCE_LABELS: Record<string, string> = {
  cash_cut: 'Corte de caja',
  cash_cut_revision: 'Corrección de corte',
  account_payment: 'Abono a cuenta de cliente',
  purchase_receipt: 'Recepción de compra',
  supplier_payment: 'Pago a proveedor',
  manual: 'Capturada a mano',
  reversal: 'Reversa',
};

/**
 * Today in the time zone of the business.
 *
 * @param now - The moment; tests pass a fixed one.
 * @returns Such as `2026-12-26`.
 */
export function businessToday(now: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: ZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

function lastDayOf(month: string): string {
  const [year, monthNumber] = month.split('-').map(Number) as [number, number];
  const days = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
  return `${month}-${String(days).padStart(2, '0')}`;
}

function single(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/**
 * Reads the period of the URL: `from` and `to`, or else the current month of the business.
 *
 * @param from - The `from` search parameter.
 * @param to - The `to` search parameter.
 * @param now - The moment; tests pass a fixed one.
 * @returns A valid range with `from` not after `to`.
 */
export function parsePeriod(from: string | string[] | undefined, to: string | string[] | undefined, now: Date = new Date()): Period {
  const first = single(from);
  const last = single(to);
  if (first && last && ISO_DAY.test(first) && ISO_DAY.test(last) && first <= last) {
    return { from: first, to: last };
  }
  const month = businessToday(now).slice(0, 7);
  return { from: `${month}-01`, to: lastDayOf(month) };
}

/**
 * Reads a month of the URL for the SAT files.
 *
 * @param value - The `month` search parameter.
 * @param now - The moment; tests pass a fixed one.
 * @returns Such as `2026-12`; the month before the current one when missing, the one usually sent.
 */
export function parseMonth(value: string | string[] | undefined, now: Date = new Date()): string {
  const month = single(value);
  if (month && ISO_MONTH.test(month) && Number(month.slice(5)) >= 1 && Number(month.slice(5)) <= 12) {
    return month;
  }
  const [year, monthNumber] = businessToday(now).split('-').map(Number) as [number, number];
  return monthNumber === 1 ? `${year - 1}-12` : `${year}-${String(monthNumber - 1).padStart(2, '0')}`;
}

/**
 * The query string of a period, to keep it across links.
 *
 * @param period - The range.
 * @returns Such as `from=2026-12-01&to=2026-12-31`.
 */
export function periodQuery(period: Period): string {
  return new URLSearchParams({ from: period.from, to: period.to }).toString();
}

/**
 * Formats an amount in cents as pesos.
 *
 * @param cents - The amount.
 * @returns Such as `$1,240.50`, or `-$3.00`.
 */
export function formatCents(cents: number): string {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  return `${sign}$${Math.floor(abs / 100).toLocaleString('en-US')}.${String(abs % 100).padStart(2, '0')}`;
}

/**
 * Formats a share of net sales.
 *
 * @param shareBp - Basis points, or `null` without sales.
 * @returns Such as `66.67%`, or an empty text.
 */
export function formatShare(shareBp: number | null): string {
  return shareBp === null ? '' : `${(shareBp / 100).toFixed(2)}%`;
}

/**
 * Names where an entry came from.
 *
 * @param source - Such as `cash_cut`.
 * @returns Its name in Spanish.
 */
export function sourceLabel(source: string): string {
  return SOURCE_LABELS[source] ?? source;
}

/**
 * Names the kind of an entry.
 *
 * @param kind - `income`, `expense` or `journal`.
 * @returns Such as `Ingresos`.
 */
export function kindLabel(kind: string): string {
  return ENTRY_KINDS.find((entry) => entry.kind === kind)?.label ?? kind;
}

/**
 * Reads an amount in pesos typed by the owner.
 *
 * @param text - Such as `1240.5`, with no sign, commas or symbol.
 * @returns The cents, `null` for an empty field, or `undefined` for text that is not an amount.
 */
export function pesosToCents(text: string): number | null | undefined {
  const value = text.trim();
  if (value === '') {
    return null;
  }
  if (!PESOS.test(value)) {
    return undefined;
  }
  const [whole, fraction = ''] = value.split('.') as [string, string?];
  return Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
}

/** The manual entry read from the form, or the first problem found. */
export type EntryFormResult = { ok: true; entry: ManualEntry } | { ok: false; problem: string };

/**
 * Reads the manual entry form: date, kind, description and up to {@link ENTRY_FORM_LINES} lines, each with an account
 * and an amount on one side. It checks here what the owner can fix at once; the core checks everything again.
 *
 * @param form - Fields `date`, `kind`, `description`, and `account-N`, `debit-N`, `credit-N`, `memo-N` for each row.
 * @returns The entry, or the problem in plain Spanish.
 */
export function readEntryForm(form: FormData): EntryFormResult {
  const date = String(form.get('date') ?? '');
  const kind = String(form.get('kind') ?? '');
  const description = String(form.get('description') ?? '').trim();
  if (!ISO_DAY.test(date)) {
    return { ok: false, problem: 'Escribe la fecha de la póliza.' };
  }
  if (!ENTRY_KINDS.some((entry) => entry.kind === kind)) {
    return { ok: false, problem: 'Elige el tipo de póliza.' };
  }
  if (description === '') {
    return { ok: false, problem: 'Escribe el concepto de la póliza.' };
  }
  const lines: ManualEntry['lines'] = [];
  let debits = 0;
  let credits = 0;
  for (let row = 1; row <= ENTRY_FORM_LINES; row++) {
    const accountId = String(form.get(`account-${row}`) ?? '');
    const debit = pesosToCents(String(form.get(`debit-${row}`) ?? ''));
    const credit = pesosToCents(String(form.get(`credit-${row}`) ?? ''));
    if (debit === undefined || credit === undefined) {
      return { ok: false, problem: `El importe del renglón ${row} no es una cantidad válida.` };
    }
    if (accountId === '' && debit === null && credit === null) {
      continue;
    }
    if (!UUID.test(accountId)) {
      return { ok: false, problem: `Elige la cuenta del renglón ${row}.` };
    }
    if ((debit ?? 0) > 0 === (credit ?? 0) > 0) {
      return { ok: false, problem: `El renglón ${row} lleva un cargo o un abono, no los dos ni ninguno.` };
    }
    debits += debit ?? 0;
    credits += credit ?? 0;
    const memo = String(form.get(`memo-${row}`) ?? '').trim();
    lines.push({ accountId, debitCents: debit, creditCents: credit, description: memo === '' ? null : memo });
  }
  if (lines.length < 2) {
    return { ok: false, problem: 'Una póliza lleva al menos dos renglones.' };
  }
  if (debits !== credits) {
    return { ok: false, problem: `No cuadra: los cargos suman ${formatCents(debits)} y los abonos ${formatCents(credits)}.` };
  }
  return { ok: true, entry: { date, kind: kind as JournalEntry['kind'], description, lines } };
}

/** Why a call to the accounting endpoints failed, as a URL parameter. */
export type AccountingFailure = 'forbidden' | 'not_found' | 'conflict' | 'invalid' | 'unavailable' | 'unknown';

/**
 * Classifies a failed call.
 *
 * @param status - The HTTP status, or 0 without an answer.
 * @returns A short reason for the URL.
 */
export function failureOf(status: number): AccountingFailure {
  switch (status) {
    case 403:
      return 'forbidden';
    case 404:
      return 'not_found';
    case 409:
      return 'conflict';
    case 422:
      return 'invalid';
    default:
      return status === 0 || status >= 500 ? 'unavailable' : 'unknown';
  }
}

const FAILURE_TEXT: Record<AccountingFailure, string> = {
  forbidden: 'Solo el dueño puede ver y capturar la contabilidad.',
  not_found: 'Esa póliza o cuenta ya no existe.',
  conflict: 'Eso ya se había hecho: una póliza se reversa una sola vez y un número de cuenta no se repite.',
  invalid: 'El sistema no aceptó los datos. Revísalos e inténtalo de nuevo.',
  unavailable: 'No pudimos hablar con el sistema central. Inténtalo en unos minutos.',
  unknown: 'Algo salió mal. Inténtalo de nuevo.',
};

/**
 * Explains a failure in plain Spanish.
 *
 * @param failure - The `failed` search parameter.
 * @returns The sentence for the owner.
 */
export function failureText(failure: string | undefined): string {
  return FAILURE_TEXT[(failure ?? 'unknown') as AccountingFailure] ?? FAILURE_TEXT.unknown;
}
