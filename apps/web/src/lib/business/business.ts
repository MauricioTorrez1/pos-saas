import type { BusinessModule, ControlledSale, DiningTable, ModuleAvailability, TableDraft } from './business-api';

/** The columns and rows of the map, as the contract fixes them. */
export const GRID = { columns: 12, rows: 8 } as const;

/** How the panel names each module. */
export const MODULE_LABELS: Readonly<Record<BusinessModule, { title: string; detail: string }>> = {
  dining: { title: 'Restaurante: mesas y comandas', detail: 'La caja muestra el mapa de mesas, abre cuentas y manda comandas a cocina.' },
  pharmacy: { title: 'Farmacia: ventas con receta', detail: 'El panel muestra el reporte de ventas con receta. La caja pide la receta siempre que el producto lo diga.' },
};

/** What the row of a module in «Módulos» lets the owner do. */
export interface ModuleRow {
  /** Whether the button to turn it on or off is shown. */
  canToggle: boolean;
  /** Why it cannot be turned on, or what happens if it is turned off; null when the plan includes it. */
  planNote: string | null;
}

/**
 * Decides the row of a module by the plan (ADR 0160). A module the plan leaves out cannot be turned on; one that was
 * already on stays on and can be turned off, but not back on. When the panel cannot read the plan, the core still
 * refuses a module the plan leaves out, so the row stays as it was.
 *
 * @param module - The module.
 * @param enabled - Whether it is on.
 * @param availability - What the plan allows, or null when it could not be read.
 * @returns What the row shows.
 */
export function moduleRow(module: BusinessModule, enabled: boolean, availability: ModuleAvailability | null): ModuleRow {
  if (availability === null || availability.available[module] !== false) {
    return { canToggle: true, planNote: null };
  }
  if (enabled) {
    return { canToggle: true, planNote: `Tu plan ${availability.planName} ya no lo incluye: sigue encendido, pero si lo apagas no podrás volver a encenderlo.` };
  }
  return { canToggle: false, planNote: `No está incluido en tu plan ${availability.planName}.` };
}

const NAME = /^\S(.*\S)?$/u;

function text(form: FormData, field: string): string {
  return String(form.get(field) ?? '').trim();
}

function integerIn(value: string, min: number, max: number): number | null {
  if (!/^\d{1,3}$/u.test(value)) {
    return null;
  }
  const parsed = Number(value);
  return parsed >= min && parsed <= max ? parsed : null;
}

/**
 * Reads a name of a table, an area or a station as the core accepts it: 1 to 40 characters.
 *
 * @param value - What was typed.
 * @returns The name without spaces at the ends, or null.
 */
export function readName(value: string): string | null {
  const name = value.trim();
  return name.length >= 1 && name.length <= 40 && NAME.test(name) ? name : null;
}

/**
 * Reads the form of a table: name, area (blank means none), seats from 1 to 30 and its cell on the map.
 *
 * @param form - The fields `name`, `area`, `seats`, `x`, `y`.
 * @returns The draft, or null if a field would be refused.
 */
export function readTableForm(form: FormData): Required<Pick<TableDraft, 'name' | 'area' | 'seats' | 'x' | 'y'>> | null {
  const name = readName(text(form, 'name'));
  const areaText = text(form, 'area');
  const area = areaText === '' ? null : readName(areaText);
  const seats = integerIn(text(form, 'seats'), 1, 30);
  const x = integerIn(text(form, 'x'), 0, GRID.columns - 1);
  const y = integerIn(text(form, 'y'), 0, GRID.rows - 1);
  if (name === null || (areaText !== '' && area === null) || seats === null || x === null || y === null) {
    return null;
  }
  return { name, area, seats, x, y };
}

/**
 * Places the active tables on the cells of the map.
 *
 * @param tables - The tables of a branch.
 * @returns For each row, its cells: the table there, or null.
 */
export function mapOf(tables: readonly DiningTable[]): (DiningTable | null)[][] {
  const rows = Array.from({ length: GRID.rows }, () => Array.from<DiningTable | null>({ length: GRID.columns }).fill(null));
  for (const table of tables.filter((candidate) => candidate.active)) {
    rows[table.y]![table.x] = table;
  }
  return rows;
}

/**
 * The first free cell, reading the map row by row, for a new table.
 *
 * @param tables - The tables of a branch.
 * @returns The cell, or null when the map is full.
 */
export function firstFreeCell(tables: readonly DiningTable[]): { x: number; y: number } | null {
  const rows = mapOf(tables);
  for (let y = 0; y < GRID.rows; y += 1) {
    const x = rows[y]!.findIndex((cell) => cell === null);
    if (x >= 0) {
      return { x, y };
    }
  }
  return null;
}

/**
 * Works out the products of a station after the owner checked some of those shown: the ones not shown stay.
 *
 * @param current - What the station prepares now.
 * @param shown - The products the screen listed.
 * @param checked - Those of them that were checked.
 * @returns The new list, without repeats.
 */
export function mergeStationProducts(current: readonly string[], shown: readonly string[], checked: readonly string[]): string[] {
  const hidden = current.filter((productId) => !shown.includes(productId));
  return [...new Set([...hidden, ...checked.filter((productId) => shown.includes(productId))])];
}

function csvCell(value: string): string {
  // A cell that starts like a formula is written as text, so a spreadsheet never runs it.
  const safe = /^[=+\-@\t\r]/u.test(value) ? `'${value}` : value;
  return /[",\n\r]/u.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

/**
 * Writes the controlled sales as CSV for the health authority's book, one line per product sold.
 *
 * @param sales - The lines of the report.
 * @returns The CSV text, with a header.
 */
export function controlledSalesCsv(sales: readonly ControlledSale[]): string {
  const header = ['Día', 'Caja', 'Folio', 'Producto', 'Cantidad', 'Médico', 'Cédula', 'Fecha de receta', 'Folio de receta', 'Retenida', 'Vendió'];
  const rows = sales.map((sale) => [
    sale.businessDate,
    sale.registerCode,
    String(sale.folio),
    sale.productName,
    quantityText(sale.quantityMilli, sale.unit),
    sale.doctorName,
    sale.doctorLicense,
    sale.issuedOn,
    sale.folioOnRx ?? '',
    sale.retained ? 'Sí' : 'No',
    sale.cashierName ?? '',
  ]);
  return [header, ...rows].map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

/**
 * Shows a quantity: whole for pieces, with three decimals otherwise.
 *
 * @param milli - Thousandths of the unit.
 * @param unit - The unit code.
 * @returns Text such as «2 pza» or «1.500 kg».
 */
export function quantityText(milli: number, unit: string): string {
  if (unit === 'piece') {
    return `${milli / 1000} pza`;
  }
  return `${Math.trunc(milli / 1000)}.${String(milli % 1000).padStart(3, '0')} ${unit}`;
}

/**
 * Reads the range of the report: both days valid, in order and at most 366 days apart; the last 30 days otherwise.
 *
 * @param from - `YYYY-MM-DD` from the query.
 * @param to - `YYYY-MM-DD` from the query.
 * @param today - The business day of today.
 * @returns The range to ask for.
 */
export function reportRange(from: string | undefined, to: string | undefined, today: string): { from: string; to: string } {
  const day = /^\d{4}-\d{2}-\d{2}$/u;
  const span = from && to && day.test(from) && day.test(to) ? (Date.parse(to) - Date.parse(from)) / 86_400_000 : Number.NaN;
  if (span >= 0 && span <= 366) {
    return { from: from!, to: to! };
  }
  const start = new Date(Date.parse(`${today}T00:00:00Z`) - 29 * 86_400_000).toISOString().slice(0, 10);
  return { from: start, to: today };
}
