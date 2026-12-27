import { DASHBOARD_TIME_ZONE } from './dashboard-api';

const BUSINESS_DAY = new Intl.DateTimeFormat('en-CA', { timeZone: DASHBOARD_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' });

/**
 * Today in the time zone of the business, the one the main process checks the prescription date with, so the screen
 * never offers a day the register would refuse as one that has not come yet.
 *
 * @param now - The moment; the clock by default.
 * @returns The day as `YYYY-MM-DD`.
 */
export function businessToday(now: Date = new Date()): string {
  return BUSINESS_DAY.format(now);
}

/** Whether a sale of a product asks for the medical prescription, and keeps it (F4-21, ADR 0157). */
export type PrescriptionRule = 'none' | 'required' | 'retained';

/** Every rule, in the order the panel of the product offers them. */
export const PRESCRIPTION_RULES: readonly PrescriptionRule[] = ['none', 'required', 'retained'];

/** How the panel of the product names each rule. */
export const PRESCRIPTION_RULE_LABELS: Readonly<Record<PrescriptionRule, string>> = {
  none: 'No pide receta',
  required: 'Pide receta',
  retained: 'Pide receta y se retiene (antibióticos)',
};

/** The prescription the cashier captured once for a sale, copied to each line of a product that asks for one. */
export interface SalePrescription {
  /** The doctor who wrote it, 3 to 120 characters. */
  readonly doctorName: string;
  /** The professional license of the doctor: 7 or 8 digits. */
  readonly doctorLicense: string;
  /** The day it was written, `YYYY-MM-DD`: not after today and at most 180 days before. */
  readonly issuedOn: string;
  /** Its folio, when the prescription has one. */
  readonly folio?: string;
  /** Whether the pharmacy keeps the paper; always true when a product of the sale says so. */
  readonly retained: boolean;
}

/** The longest a prescription is accepted after it was written. */
export const PRESCRIPTION_VALID_DAYS = 180;

const LICENSE = /^[0-9]{7,8}$/;
const DAY = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/;
const DAY_MS = 86_400_000;

/**
 * Says what is wrong with a prescription, in the words the cashier reads, or null when it may go with the sale.
 *
 * @param prescription what the cashier typed
 * @param today the local day of the register, `YYYY-MM-DD`
 * @param mustRetain whether a product of the sale keeps its prescription
 * @returns the problem, or null
 */
export function prescriptionProblem(prescription: SalePrescription, today: string, mustRetain: boolean): string | null {
  const doctorName = prescription.doctorName.trim();
  if (doctorName.length < 3 || doctorName.length > 120) {
    return 'Escribe el nombre del médico.';
  }
  if (!LICENSE.test(prescription.doctorLicense.trim())) {
    return 'La cédula profesional son 7 u 8 dígitos.';
  }
  if (!DAY.test(prescription.issuedOn) || Number.isNaN(Date.parse(`${prescription.issuedOn}T00:00:00Z`))) {
    return 'Escribe la fecha de la receta.';
  }
  const age = (Date.parse(`${today}T00:00:00Z`) - Date.parse(`${prescription.issuedOn}T00:00:00Z`)) / DAY_MS;
  if (age < 0) {
    return 'La fecha de la receta no puede ser de un día que no ha llegado.';
  }
  if (age > PRESCRIPTION_VALID_DAYS) {
    return `La receta tiene más de ${PRESCRIPTION_VALID_DAYS} días.`;
  }
  const folio = prescription.folio?.trim() ?? '';
  if (folio.length > 40) {
    return 'El folio de la receta tiene a lo más 40 caracteres.';
  }
  if (mustRetain && !prescription.retained) {
    return 'Este medicamento se vende reteniendo la receta.';
  }
  return null;
}

/**
 * Cleans a prescription as it is saved: no spaces at the ends and no empty folio.
 *
 * @param prescription what the cashier typed, already checked
 * @returns the prescription to save
 */
export function cleanPrescription(prescription: SalePrescription): SalePrescription {
  const folio = prescription.folio?.trim() ?? '';
  return {
    doctorName: prescription.doctorName.trim(),
    doctorLicense: prescription.doctorLicense.trim(),
    issuedOn: prescription.issuedOn,
    ...(folio === '' ? {} : { folio }),
    retained: prescription.retained,
  };
}
