/**
 * The module, table and controlled-sales endpoints of the core (F4-19, F4-21, ADR 0158), in memory, for the Playwright
 * tests. It keeps the contract the panel relies on: only the owner changes or reads them (403 otherwise), a table name
 * and a cell are unique among the active tables of a branch (409), and the report needs a range in order.
 * The rules behind them are the core's own, tested by DiningAndPrescriptionsSyncTest.
 */
import type { CoreContext } from './fake-core.ts';
import type { IncomingMessage } from 'node:http';

interface StoredTable {
  id: string;
  branchId: string;
  name: string;
  area: string | null;
  seats: number;
  x: number;
  y: number;
  active: boolean;
}

interface StoredStation {
  id: string;
  name: string;
  position: number;
  active: boolean;
  productIds: string[];
}

let modules = { dining: false, pharmacy: false };
let tables: StoredTable[] = [];
let stations: StoredStation[] = [];
let counter = 0;

function nextId(): string {
  counter += 1;
  return `0192f3a4-7b1c-7e2d-8a3f-5c9d1e2b5${String(counter).padStart(3, '0')}`;
}

/** Back to everything off and no tables. */
export function resetBusiness(): void {
  modules = { dining: false, pharmacy: false };
  tables = [];
  stations = [];
  counter = 0;
}

function clash(candidate: StoredTable): boolean {
  return tables.some(
    (table) =>
      table.id !== candidate.id &&
      table.active &&
      candidate.active &&
      table.branchId === candidate.branchId &&
      (table.name.toLowerCase() === candidate.name.toLowerCase() || (table.x === candidate.x && table.y === candidate.y)),
  );
}

const CONTROLLED_SALE = {
  saleId: '0192f3a4-7b1c-7e2d-8a3f-5c9d1e2b6001',
  folio: 42,
  registerCode: 'T1',
  businessDate: '2027-01-11',
  completedAt: '2027-01-11T17:00:00Z',
  productId: '0192f3a4-7b1c-7e2d-8a3f-5c9d1e2b6002',
  productName: 'Amoxicilina 500 mg',
  unit: 'piece',
  quantityMilli: 1000,
  doctorName: 'Dra. Ana López',
  doctorLicense: '1234567',
  issuedOn: '2027-01-10',
  folioOnRx: 'R-88',
  retained: true,
  cashierName: 'Rosa',
};

/**
 * Serves `/business/modules`, `/dining/tables`, `/dining/stations` and `/reports/controlled-sales`.
 *
 * @returns `true` if it handled the request.
 */
export async function handleBusiness(request: IncomingMessage, url: URL, context: CoreContext): Promise<boolean> {
  const path = url.pathname;
  if (!path.startsWith('/business/') && !path.startsWith('/dining/') && path !== '/reports/controlled-sales') {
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
  const body = async () => JSON.parse((await context.readBody()) || '{}') as Record<string, unknown>;
  const moduleMatch = /^\/business\/modules\/(dining|pharmacy)$/u.exec(path);
  const tableMatch = /^\/dining\/tables\/([0-9a-f-]{36})$/u.exec(path);
  const stationMatch = /^\/dining\/stations\/([0-9a-f-]{36})$/u.exec(path);
  if (path === '/business/modules' && request.method === 'GET') {
    context.send(200, modules);
  } else if (path === '/business/modules/available' && request.method === 'GET') {
    context.send(200, { plan: 'internal', planName: 'Interno', available: { dining: true, pharmacy: true } });
  } else if (moduleMatch && request.method === 'PUT') {
    modules = { ...modules, [moduleMatch[1]!]: (await body()).enabled === true };
    context.send(200, modules);
  } else if (path === '/dining/tables' && request.method === 'GET') {
    context.send(200, tables.filter((table) => table.branchId === url.searchParams.get('branchId')));
  } else if (path === '/dining/tables' && request.method === 'POST') {
    const draft = await body();
    const table = { id: nextId(), branchId: String(draft.branchId), name: String(draft.name), area: (draft.area as string | null) ?? null,
      seats: Number(draft.seats), x: Number(draft.x), y: Number(draft.y), active: true };
    if (clash(table)) {
      context.send(409, { code: 'table_taken' });
    } else {
      tables.push(table);
      context.send(201, table);
    }
  } else if (tableMatch && request.method === 'PUT') {
    const index = tables.findIndex((table) => table.id === tableMatch[1]);
    const changed = { ...tables[index]!, ...(await body()) } as StoredTable;
    if (index < 0) {
      context.send(404, { code: 'not_found' });
    } else if (clash(changed)) {
      context.send(409, { code: 'table_taken' });
    } else {
      tables[index] = changed;
      context.send(200, changed);
    }
  } else if (path === '/dining/stations' && request.method === 'GET') {
    context.send(200, stations);
  } else if (path === '/dining/stations' && request.method === 'POST') {
    const station = { id: nextId(), name: String((await body()).name), position: stations.length + 1, active: true, productIds: [] };
    stations.push(station);
    context.send(201, station);
  } else if (stationMatch && request.method === 'PUT') {
    const index = stations.findIndex((station) => station.id === stationMatch[1]);
    if (index < 0) {
      context.send(404, { code: 'not_found' });
    } else {
      stations[index] = { ...stations[index]!, ...(await body()) } as StoredStation;
      context.send(200, stations[index]);
    }
  } else if (path === '/reports/controlled-sales') {
    const from = url.searchParams.get('from') ?? '';
    const to = url.searchParams.get('to') ?? '';
    if (!from || !to || from > to) {
      context.send(422, { code: 'invalid_range' });
    } else {
      context.send(200, from <= CONTROLLED_SALE.businessDate && CONTROLLED_SALE.businessDate <= to ? [CONTROLLED_SALE] : []);
    }
  } else {
    context.send(404, { code: 'not_found' });
  }
  return true;
}
