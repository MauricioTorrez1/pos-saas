import { createCoreCaller, type CoreResult } from '../catalog/core-api';
import type { PanelConfig } from '../config';

/** The modules the owner turns on (F4-19, F4-21, ADR 0158). */
export type BusinessModule = 'dining' | 'pharmacy';

/** Which modules are on, as `GET /business/modules` returns them. */
export type BusinessModules = Record<BusinessModule, boolean>;

/** Which modules the plan lets the owner turn on (ADR 0160), as `GET /business/modules/available` returns them. */
export interface ModuleAvailability {
  /** The code of the plan, such as `free`. */
  plan: string;
  /** Its name, such as `Gratis`. */
  planName: string;
  available: Record<BusinessModule, boolean>;
}

/** A table of the map of a branch, on a grid of 12 columns by 8 rows counted from 0. */
export interface DiningTable {
  id: string;
  branchId: string;
  name: string;
  area: string | null;
  seats: number;
  x: number;
  y: number;
  active: boolean;
}

/** What the panel sends to add or change a table. */
export interface TableDraft {
  branchId?: string;
  name?: string;
  area?: string | null;
  seats?: number;
  x?: number;
  y?: number;
  active?: boolean;
}

/** A station of the kitchen with the products it prepares. */
export interface KitchenStation {
  id: string;
  name: string;
  position: number;
  active: boolean;
  productIds: string[];
}

/** One line sold with a medical prescription, as `GET /reports/controlled-sales` lists it. */
export interface ControlledSale {
  saleId: string;
  folio: number;
  registerCode: string;
  businessDate: string;
  completedAt: string;
  productId: string;
  productName: string;
  unit: string;
  quantityMilli: number;
  doctorName: string;
  doctorLicense: string;
  issuedOn: string;
  folioOnRx: string | null;
  retained: boolean;
  cashierName: string | null;
}

/** A client of the modules, the tables and the controlled sales, bound to one request's token. Server-side only. */
export interface BusinessApi {
  modules(): Promise<CoreResult<BusinessModules>>;
  availableModules(): Promise<CoreResult<ModuleAvailability>>;
  setModule(module: BusinessModule, enabled: boolean): Promise<CoreResult<BusinessModules>>;
  tables(branchId: string): Promise<CoreResult<DiningTable[]>>;
  createTable(draft: TableDraft): Promise<CoreResult<DiningTable>>;
  updateTable(id: string, draft: TableDraft): Promise<CoreResult<DiningTable>>;
  stations(): Promise<CoreResult<KitchenStation[]>>;
  createStation(name: string): Promise<CoreResult<KitchenStation>>;
  updateStation(id: string, change: { name?: string; active?: boolean; productIds?: string[] }): Promise<CoreResult<KitchenStation>>;
  controlledSales(from: string, to: string): Promise<CoreResult<ControlledSale[]>>;
}

/**
 * Creates a client of `/business/modules` (and what the plan allows of them), `/dining/*` and `/reports/controlled-sales`. Only the owner changes them or
 * reads the controlled sales; the core answers 403 to anyone else whatever the panel shows.
 *
 * @param config - Panel settings; only `coreApiUrl` is used.
 * @param accessToken - Access token of the session.
 * @param fetcher - HTTP client; tests pass a fake.
 */
export function createBusinessApi(config: PanelConfig, accessToken: string, fetcher: typeof fetch = fetch): BusinessApi {
  const call = createCoreCaller(config, accessToken, fetcher);
  const json = (method: string, body: unknown) => ({ method, body: JSON.stringify(body) });
  return {
    modules: () => call<BusinessModules>('/business/modules'),
    availableModules: () => call<ModuleAvailability>('/business/modules/available'),
    setModule: (module, enabled) => call<BusinessModules>(`/business/modules/${encodeURIComponent(module)}`, json('PUT', { enabled })),
    tables: (branchId) => call<DiningTable[]>(`/dining/tables?${new URLSearchParams({ branchId })}`),
    createTable: (draft) => call<DiningTable>('/dining/tables', json('POST', draft)),
    updateTable: (id, draft) => call<DiningTable>(`/dining/tables/${encodeURIComponent(id)}`, json('PUT', draft)),
    stations: () => call<KitchenStation[]>('/dining/stations'),
    createStation: (name) => call<KitchenStation>('/dining/stations', json('POST', { name })),
    updateStation: (id, change) => call<KitchenStation>(`/dining/stations/${encodeURIComponent(id)}`, json('PUT', change)),
    controlledSales: (from, to) => call<ControlledSale[]>(`/reports/controlled-sales?${new URLSearchParams({ from, to })}`),
  };
}
