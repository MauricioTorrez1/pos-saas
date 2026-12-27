import type { TransferStatus } from './branches-api';

/** The states the transfer list filters by, in the order the screen shows them. */
export const TRANSFER_FILTERS: readonly { status: TransferStatus; label: string }[] = [
  { status: 'sent', label: 'En camino' },
  { status: 'received', label: 'Recibidos' },
  { status: 'received_with_differences', label: 'Con diferencias' },
];

const STATUS_LABELS: Readonly<Record<TransferStatus, string>> = {
  sent: 'En camino',
  received: 'Recibido',
  received_with_differences: 'Recibido con diferencias',
};

/** What went wrong with a call, as the screens say it. */
export type BranchFailure = 'forbidden' | 'not_found' | 'code_taken' | 'plan_limit' | 'invalid' | 'unavailable' | 'unknown';

const FAILURE_TEXT: Readonly<Record<BranchFailure, string>> = {
  forbidden: 'Solo el dueño puede dar de alta sucursales o cambiarles el nombre.',
  not_found: 'No encontramos esa sucursal o ese traspaso.',
  code_taken: 'Ya hay una sucursal con esa clave. Usa otra.',
  plan_limit: 'Tu plan ya no permite más sucursales o cajas. Revisa «Plan» para cambiarlo; las ventas siguen igual.',
  invalid: 'Revisa la clave y el nombre: la clave lleva de 1 a 10 letras mayúsculas o números, y el nombre hasta 80 letras.',
  unavailable: 'El servidor no respondió. Intenta de nuevo en un momento.',
  unknown: 'Algo salió mal. Intenta de nuevo.',
};

const BRANCH_CODE = /^[A-Z0-9]{1,10}$/;
const MAX_NAME = 80;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Says the state of a transfer in plain Spanish.
 *
 * @param status - The state computed by the core.
 * @returns Such as «En camino».
 */
export function transferStatusLabel(status: TransferStatus): string {
  return STATUS_LABELS[status];
}

/**
 * Reads the state filter of the transfer list.
 *
 * @param value - The `status` search parameter.
 * @returns The state, or `null` for every state.
 */
export function parseTransferFilter(value: string | string[] | undefined): TransferStatus | null {
  const text = Array.isArray(value) ? value[0] : value;
  return TRANSFER_FILTERS.find((filter) => filter.status === text)?.status ?? null;
}

/**
 * Maps the HTTP status of a failed call to what the screen says.
 *
 * @param status - The status, `0` when the core did not answer.
 * @param code - The `code` of the problem body, when there is one.
 * @returns The failure.
 */
export function branchFailureOf(status: number, code?: unknown): BranchFailure {
  if (status === 403) {
    return 'forbidden';
  }
  if (status === 404) {
    return 'not_found';
  }
  if (status === 402 || code === 'plan_limit_reached') {
    return 'plan_limit';
  }
  if (status === 409 || code === 'code_taken') {
    return 'code_taken';
  }
  if (status === 400 || status === 422) {
    return 'invalid';
  }
  return status === 0 || status >= 500 ? 'unavailable' : 'unknown';
}

/**
 * Says a failure in plain Spanish.
 *
 * @param failure - The failure from a search parameter, possibly unknown.
 * @returns The text.
 */
export function branchFailureText(failure: string | undefined): string {
  return FAILURE_TEXT[(failure ?? 'unknown') as BranchFailure] ?? FAILURE_TEXT.unknown;
}

/**
 * Reads the form of a new branch: the code goes to capitals and the name is trimmed.
 *
 * @param form - `code` and `name`.
 * @returns The branch to create, or `null` when a field is not valid.
 */
export function readBranchForm(form: FormData): { code: string; name: string } | null {
  const code = String(form.get('code') ?? '').trim().toUpperCase();
  const name = String(form.get('name') ?? '').trim();
  return BRANCH_CODE.test(code) && name.length > 0 && name.length <= MAX_NAME ? { code, name } : null;
}

/**
 * Reads the form of a new register: its code, which prefixes its folios, goes to capitals.
 *
 * @param form - `registerCode` and `registerName`.
 * @returns The register to issue a key for, or `null` when a field is not valid.
 */
export function readRegisterForm(form: FormData): { registerCode: string; registerName: string } | null {
  const registerCode = String(form.get('registerCode') ?? '').trim().toUpperCase();
  const registerName = String(form.get('registerName') ?? '').trim();
  return BRANCH_CODE.test(registerCode) && registerName.length > 0 && registerName.length <= MAX_NAME ? { registerCode, registerName } : null;
}

/**
 * Reads a new name of a branch.
 *
 * @param form - `name`.
 * @returns The trimmed name, or `null` when it is empty or too long.
 */
export function readBranchName(form: FormData): string | null {
  const name = String(form.get('name') ?? '').trim();
  return name.length > 0 && name.length <= MAX_NAME ? name : null;
}

/**
 * Shows a quantity in thousandths with its unit: whole for pieces and with three decimals for what is measured.
 *
 * @param milli - The quantity in thousandths; it may be negative.
 * @param unit - The unit of the product, `piece` when unknown.
 * @returns Such as «12 pza» or «-3.500 kg».
 */
export function formatMilli(milli: number, unit: string | null): string {
  const sign = milli < 0 ? '-' : '';
  const abs = Math.abs(milli);
  const whole = Math.floor(abs / 1000).toLocaleString('en-US');
  const label = UNIT_LABELS[unit ?? 'piece'] ?? '';
  if ((unit ?? 'piece') === 'piece' && abs % 1000 === 0) {
    return `${sign}${whole} ${label}`.trim();
  }
  return `${sign}${whole}.${String(abs % 1000).padStart(3, '0')} ${label}`.trim();
}

const UNIT_LABELS: Readonly<Record<string, string>> = { piece: 'pza', meter: 'm', kilogram: 'kg', liter: 'L' };

/**
 * The range of the summary: the days asked for, or this month so far.
 *
 * @param from - The `from` search parameter.
 * @param to - The `to` search parameter.
 * @param today - Today in the time zone of the business, `YYYY-MM-DD`.
 * @returns The first and the last day.
 */
export function summaryRange(from: string | undefined, to: string | undefined, today: string): { from: string; to: string } {
  const valid = (day: string | undefined): day is string => day !== undefined && DAY.test(day);
  return { from: valid(from) ? from : `${today.slice(0, 8)}01`, to: valid(to) ? to : today };
}

/**
 * Today in the time zone of the business.
 *
 * @param now - The moment, now by default.
 * @returns `YYYY-MM-DD`.
 */
export function businessToday(now: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Mexico_City' }).format(now);
}
