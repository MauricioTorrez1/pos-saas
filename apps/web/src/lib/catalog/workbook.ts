import { WORKBOOK_FIELDS, type WorkbookColumns, type WorkbookField, type WorkbookSheet } from './types';

/** The core refuses workbooks above 5 MB (ADR 0140); the panel says so before sending one. */
export const MAX_WORKBOOK_BYTES = 5 * 1024 * 1024;

/** Spanish label of each field, as the owner reads it next to the column picker. */
export const WORKBOOK_FIELD_LABELS: Record<WorkbookField, string> = {
  code: 'Código del producto',
  name: 'Nombre del producto',
  price: 'Precio de venta',
  unit: 'Unidad',
  tax: 'IVA',
  satProductKey: 'Clave SAT',
  satUnitKey: 'Clave unidad SAT',
};

/** Fields without which no product can be created. */
export const REQUIRED_WORKBOOK_FIELDS: readonly WorkbookField[] = ['code', 'name', 'price'];

const ZIP_SIGNATURE = [0x50, 0x4b, 0x03, 0x04];

/**
 * Tells an Excel workbook from a CSV file by its first bytes, not by its name, since a file can be renamed.
 *
 * @param bytes - The start of the file; four bytes are enough.
 * @returns Whether the file is a ZIP, as every `.xlsx` is.
 */
export function isWorkbook(bytes: Uint8Array): boolean {
  return ZIP_SIGNATURE.every((byte, index) => bytes[index] === byte);
}

/**
 * The letter Excel shows on top of a column.
 *
 * @param index - The column, from 0.
 * @returns `A` for 0, `Z` for 25, `AA` for 26.
 */
export function columnLetter(index: number): string {
  let letters = '';
  for (let rest = index + 1; rest > 0; rest = Math.floor((rest - 1) / 26)) {
    letters = String.fromCharCode(65 + ((rest - 1) % 26)) + letters;
  }
  return letters;
}

/**
 * The sheet to show first: the first visible one whose titles name the code, the name and the price, else the first
 * visible one, else the first.
 *
 * @param sheets - The sheets of the workbook.
 * @returns Its index, or `-1` for a workbook without sheets.
 */
export function initialSheet(sheets: WorkbookSheet[]): number {
  const complete = sheets.findIndex(
    (sheet) => !sheet.hidden && REQUIRED_WORKBOOK_FIELDS.every((field) => sheet.suggested[field] !== undefined),
  );
  if (complete >= 0) {
    return complete;
  }
  const visible = sheets.findIndex((sheet) => !sheet.hidden);
  return visible >= 0 ? visible : sheets.length > 0 ? 0 : -1;
}

/**
 * Says what keeps the chosen columns from being checked, in Spanish for the owner.
 *
 * @param columns - The column picked for each field.
 * @returns A sentence, or `null` when the code, the name and the price have a column each and no column repeats.
 */
export function columnsProblem(columns: WorkbookColumns): string | null {
  const missing = REQUIRED_WORKBOOK_FIELDS.filter((field) => columns[field] === undefined);
  if (missing.length > 0) {
    return `Elige la columna de: ${missing.map((field) => WORKBOOK_FIELD_LABELS[field]).join(', ')}.`;
  }
  const used = WORKBOOK_FIELDS.map((field) => columns[field]).filter((column) => column !== undefined);
  if (new Set(used).size !== used.length) {
    return 'Elegiste la misma columna para dos campos. Cada columna llena un solo campo.';
  }
  return null;
}

/**
 * The query of `POST /imports/catalog/workbook`.
 *
 * @param sheet - The name of the sheet.
 * @param columns - The column picked for each field.
 * @param dryRun - Whether to only check the sheet.
 */
export function workbookQuery(sheet: string, columns: WorkbookColumns, dryRun: boolean): string {
  const params = new URLSearchParams({ sheet, dryRun: String(dryRun) });
  for (const field of WORKBOOK_FIELDS) {
    const column = columns[field];
    if (column !== undefined) {
      params.set(field, String(column));
    }
  }
  return params.toString();
}

/**
 * Reads the columns of a submitted form, where each field is sent as `column.<field>` with the column number.
 *
 * @param read - Gives the text of a field of the form.
 * @returns The columns, without the fields left empty or holding something that is not a column number.
 */
export function columnsFromForm(read: (name: string) => string): WorkbookColumns {
  const columns: WorkbookColumns = {};
  for (const field of WORKBOOK_FIELDS) {
    const text = read(`column.${field}`);
    if (/^\d{1,3}$/.test(text)) {
      columns[field] = Number(text);
    }
  }
  return columns;
}
