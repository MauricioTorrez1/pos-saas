import type { EvidenceItem, FraudAlert, FraudAlertThresholds } from './alerts-api';

const ZONE = 'America/Mexico_City';

/** The statuses the list filters by, with the words of the screen. */
export const ALERT_STATUSES: readonly { status: FraudAlert['status']; label: string }[] = [
  { status: 'open', label: 'Por revisar' },
  { status: 'acknowledged', label: 'Revisadas' },
  { status: 'dismissed', label: 'Descartadas' },
];

const RULE_LABELS: Record<string, string> = {
  return_spike: 'Devoluciones fuera de lo normal',
  cut_shortage: 'Faltantes repetidos en el corte',
  price_drop: 'Bajada fuerte de precio',
  off_hours: 'Movimientos a deshoras',
};

const KIND_LABELS: Record<string, string> = {
  sale: 'Venta',
  return: 'Devolución',
  cut: 'Corte de caja',
  cash_out: 'Retiro de efectivo',
  price_change: 'Cambio de precio',
};

/**
 * Names a rule in plain Spanish.
 *
 * @param rule - The rule id, such as `return_spike`.
 * @returns Its name; an unknown rule shows its id.
 */
export function ruleLabel(rule: string): string {
  return RULE_LABELS[rule] ?? rule;
}

/**
 * Names the kind of a record behind an alert.
 *
 * @param kind - Such as `sale` or `cut`.
 * @returns Its name in Spanish.
 */
export function kindLabel(kind: string): string {
  return KIND_LABELS[kind] ?? kind;
}

/**
 * Names a status.
 *
 * @param status - The status of an alert.
 * @returns Such as `Por revisar`.
 */
export function statusLabel(status: FraudAlert['status']): string {
  return ALERT_STATUSES.find((entry) => entry.status === status)?.label ?? status;
}

/**
 * Reads the status filter of the URL.
 *
 * @param value - The `status` search parameter.
 * @returns A known status, or `null` for all.
 */
export function parseStatusFilter(value: string | string[] | undefined): FraudAlert['status'] | null {
  const single = Array.isArray(value) ? value[0] : value;
  return ALERT_STATUSES.some((entry) => entry.status === single) ? (single as FraudAlert['status']) : null;
}

/**
 * Formats an amount in cents as pesos.
 *
 * @param cents - The amount.
 * @returns Such as `$1,240.50`.
 */
export function formatCents(cents: number): string {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  const pesos = Math.floor(abs / 100).toLocaleString('en-US');
  return `${sign}$${pesos}.${String(abs % 100).padStart(2, '0')}`;
}

/**
 * Formats a moment in the time zone of the business.
 *
 * @param iso - ISO 8601 instant.
 * @returns Such as `20/12/2026, 03:00`.
 */
export function formatMoment(iso: string): string {
  return new Intl.DateTimeFormat('es-MX', {
    timeZone: ZONE,
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(new Date(iso));
}

/**
 * Lists the records of an alert, tolerating evidence of a later shape.
 *
 * @param alert - The alert.
 * @returns Its records, in order.
 */
export function evidenceItems(alert: FraudAlert): EvidenceItem[] {
  const items = alert.evidence?.items;
  return Array.isArray(items) ? items : [];
}

/**
 * Says where a record can be seen. A changed price opens its product; a sale, return, cut or withdrawal has no page of
 * its own in the panel yet, so it points at its row in the alert.
 *
 * @param alertId - The alert that shows it.
 * @param item - The record.
 * @returns The link.
 */
export function itemHref(alertId: string, item: EvidenceItem): string {
  if (item.kind === 'price_change' && item.productId) {
    return `/catalog/${encodeURIComponent(item.productId)}`;
  }
  return `/alerts/${encodeURIComponent(alertId)}#${itemAnchor(item)}`;
}

/**
 * Returns the anchor of a record in the alert page.
 *
 * @param item - The record.
 * @returns Such as `item-0190…`.
 */
export function itemAnchor(item: EvidenceItem): string {
  return `item-${item.id}`;
}

/** The fields of the thresholds form, with their bounds and the words of the screen. */
export const NUMBER_FIELDS: readonly {
  name: keyof FraudAlertThresholds;
  label: string;
  min: number;
  max: number;
  /** The form shows pesos for an amount kept in cents. */
  pesos?: boolean;
}[] = [
  { name: 'returnSpikeMinCount', label: 'Devoluciones mínimas en 7 días', min: 1, max: 100 },
  { name: 'returnSpikeMultiplierPct', label: 'Veces lo habitual (%)', min: 150, max: 2000 },
  { name: 'cutShortageMinCents', label: 'Faltante mínimo por corte ($)', min: 1, max: 100000, pesos: true },
  { name: 'cutShortageMinCount', label: 'Cortes con faltante en 14 días', min: 2, max: 30 },
  { name: 'priceDropMinPct', label: 'Bajada mínima de precio (%)', min: 5, max: 95 },
  { name: 'offHoursMaxShareBp', label: 'Hora inusual: menos de (centésimas de %)', min: 10, max: 1000 },
  { name: 'dailyCap', label: 'Alertas nuevas por día, como máximo', min: 1, max: 100 },
];

/** The switches of the thresholds form. */
export const SWITCH_FIELDS: readonly { name: keyof FraudAlertThresholds; label: string }[] = [
  { name: 'returnSpikeEnabled', label: 'Avisar de devoluciones fuera de lo normal' },
  { name: 'cutShortageEnabled', label: 'Avisar de faltantes repetidos en el corte' },
  { name: 'priceDropEnabled', label: 'Avisar de bajadas fuertes de precio sin el dueño' },
  { name: 'offHoursEnabled', label: 'Avisar de movimientos a deshoras' },
  { name: 'emailEnabled', label: 'Mandarme las alertas nuevas por correo' },
];

/** What reading the thresholds form gives. */
export type ThresholdsForm = { ok: true; thresholds: FraudAlertThresholds } | { ok: false; field: string; message: string };

/**
 * Reads the thresholds form, checking each number against its bounds.
 *
 * @param form - The submitted form.
 * @returns The thresholds, or the first field out of range.
 */
export function readThresholdsForm(form: FormData): ThresholdsForm {
  const values: Record<string, number | boolean> = {};
  for (const { name } of SWITCH_FIELDS) {
    values[name] = form.get(name) === 'on';
  }
  for (const { name, label, min, max, pesos } of NUMBER_FIELDS) {
    const raw = String(form.get(name) ?? '').trim();
    const value = Number(raw);
    if (raw === '' || !Number.isInteger(value) || value < min || value > max) {
      return { ok: false, field: name, message: `${label}: escribe un número entero entre ${min} y ${max}.` };
    }
    values[name] = pesos ? value * 100 : value;
  }
  return { ok: true, thresholds: values as unknown as FraudAlertThresholds };
}

/** Why a call to the core failed, in the words of the screen. */
export type AlertFailure = 'forbidden' | 'not_found' | 'already_reviewed' | 'unavailable' | 'unknown';

/**
 * Classifies a failed call to the core.
 *
 * @param status - The HTTP status, or `0` when the core did not answer.
 * @returns The failure the screen explains.
 */
export function failureOf(status: number): AlertFailure {
  if (status === 403) {
    return 'forbidden';
  }
  if (status === 404) {
    return 'not_found';
  }
  if (status === 409) {
    return 'already_reviewed';
  }
  return status === 0 || status >= 500 ? 'unavailable' : 'unknown';
}

const FAILURE_TEXT: Record<AlertFailure, string> = {
  forbidden: 'Solo el dueño puede ver y revisar las alertas.',
  not_found: 'No encontramos esa alerta en tu negocio.',
  already_reviewed: 'Esta alerta ya estaba revisada. No cambió nada.',
  unavailable: 'No pudimos hablar con el servidor. Inténtalo de nuevo en un momento.',
  unknown: 'Algo salió mal. No cambió nada; inténtalo de nuevo.',
};

/**
 * Explains a failure.
 *
 * @param failure - A failure, possibly read from the URL.
 * @returns The sentence to show.
 */
export function failureText(failure: string | undefined): string {
  return FAILURE_TEXT[(failure ?? 'unknown') as AlertFailure] ?? FAILURE_TEXT.unknown;
}
