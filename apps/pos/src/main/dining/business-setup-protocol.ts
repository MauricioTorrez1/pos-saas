import type { BusinessSetup } from '../../shared/dining';
import { SyncTransportError } from '../sync/sync-transport';

const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const NAME = /^\S(.*\S)?$/;

function fail(what: string): never {
  throw new SyncTransportError(`The business setup of the core is not valid: ${what}`, null);
}

function record(value: unknown, what: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    fail(what);
  }
  return value as Record<string, unknown>;
}

function list(value: unknown, max: number, what: string): unknown[] {
  if (!Array.isArray(value) || value.length > max) {
    fail(what);
  }
  return value;
}

function id(value: unknown, what: string): string {
  return typeof value === 'string' && UUID_V7.test(value) ? value : fail(what);
}

function name(value: unknown, what: string): string {
  return typeof value === 'string' && value.length >= 1 && value.length <= 40 && NAME.test(value) ? value : fail(what);
}

function integer(value: unknown, min: number, max: number, what: string): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max ? value : fail(what);
}

/**
 * Checks the answer of `GET /sync/business-setup` as the shared contract describes it (ADR 0157).
 *
 * @param body the parsed JSON
 * @returns the setup
 * @throws SyncTransportError if it does not follow the contract, so nothing of it is applied
 */
export function parseBusinessSetupResponse(body: unknown): BusinessSetup {
  const response = record(body, 'an object');
  const modules = record(response.modules, 'the modules');
  if (typeof modules.dining !== 'boolean' || typeof modules.pharmacy !== 'boolean') {
    fail('the modules');
  }
  return {
    modules: { dining: modules.dining, pharmacy: modules.pharmacy },
    tables: list(response.tables, 200, 'the tables').map((entry) => {
      const table = record(entry, 'a table');
      return {
        id: id(table.id, 'a table'),
        name: name(table.name, 'the name of a table'),
        area: table.area === null ? null : name(table.area, 'the area of a table'),
        seats: integer(table.seats, 1, 30, 'the seats of a table'),
        x: integer(table.x, 0, 11, 'the column of a table'),
        y: integer(table.y, 0, 7, 'the row of a table'),
      };
    }),
    stations: list(response.stations, 20, 'the stations').map((entry) => {
      const station = record(entry, 'a station');
      return {
        id: id(station.id, 'a station'),
        name: name(station.name, 'the name of a station'),
        productIds: list(station.productIds, 5000, 'the products of a station').map((productId) => id(productId, 'a product of a station')),
      };
    }),
  };
}
