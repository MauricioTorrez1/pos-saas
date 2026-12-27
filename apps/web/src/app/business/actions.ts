'use server';

import { redirect } from 'next/navigation';
import { mergeStationProducts, readName, readTableForm } from '@/lib/business/business';
import type { BusinessModule } from '@/lib/business/business-api';
import { getBusinessApi } from '@/lib/server';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const MODULES: readonly BusinessModule[] = ['dining', 'pharmacy'];

function failure(status: number): string {
  if (status === 403) {
    return 'forbidden';
  }
  if (status === 402) {
    return 'plan';
  }
  return status === 0 ? 'offline' : status === 409 || status === 422 ? 'invalid' : 'failed';
}

/**
 * Turns a module on or off.
 *
 * @param form - `module` and `enabled` (`true` or `false`).
 */
export async function setModuleAction(form: FormData): Promise<void> {
  const module = String(form.get('module') ?? '') as BusinessModule;
  if (!MODULES.includes(module)) {
    redirect('/business?failed=invalid');
  }
  const result = await (await getBusinessApi()).setModule(module, form.get('enabled') === 'true');
  redirect(result.ok ? '/business?saved=1' : `/business?failed=${failure(result.status)}`);
}

/**
 * Adds a table to the map of a branch.
 *
 * @param form - `branchId`, `name`, `area`, `seats`, `x`, `y`.
 */
export async function createTableAction(form: FormData): Promise<void> {
  const branchId = String(form.get('branchId') ?? '');
  const table = readTableForm(form);
  const back = `/business/tables?branch=${encodeURIComponent(branchId)}`;
  if (!UUID.test(branchId) || table === null) {
    redirect(`${back}&failed=invalid`);
  }
  const result = await (await getBusinessApi()).createTable({ branchId, ...table });
  redirect(result.ok ? `${back}&saved=1` : `${back}&failed=${failure(result.status)}`);
}

/**
 * Changes a table, or takes it off the map.
 *
 * @param form - `id`, `branchId`, the fields of a table, and `active` (`false` to take it off).
 */
export async function updateTableAction(form: FormData): Promise<void> {
  const id = String(form.get('id') ?? '');
  const branchId = String(form.get('branchId') ?? '');
  const back = `/business/tables?branch=${encodeURIComponent(branchId)}`;
  const api = await getBusinessApi();
  if (!UUID.test(id) || !UUID.test(branchId)) {
    redirect(`${back}&failed=invalid`);
  }
  if (form.get('active') === 'false') {
    const result = await api.updateTable(id, { active: false });
    redirect(result.ok ? `${back}&saved=1` : `${back}&failed=${failure(result.status)}`);
  }
  const table = readTableForm(form);
  if (table === null) {
    redirect(`${back}&failed=invalid`);
  }
  const result = await api.updateTable(id, table);
  redirect(result.ok ? `${back}&saved=1` : `${back}&failed=${failure(result.status)}`);
}

/**
 * Adds a kitchen station.
 *
 * @param form - `branchId` (to come back) and `name`.
 */
export async function createStationAction(form: FormData): Promise<void> {
  const back = `/business/tables?branch=${encodeURIComponent(String(form.get('branchId') ?? ''))}`;
  const name = readName(String(form.get('name') ?? ''));
  if (name === null) {
    redirect(`${back}&failed=invalid`);
  }
  const result = await (await getBusinessApi()).createStation(name);
  redirect(result.ok ? `${back}&saved=1` : `${back}&failed=${failure(result.status)}`);
}

/**
 * Saves the products a station prepares: those checked among the ones shown; the rest stay as they were.
 *
 * @param form - `id`, `branchId`, `current` and `shown` (ids separated by commas), `product` (each one checked), `name`.
 */
export async function updateStationAction(form: FormData): Promise<void> {
  const id = String(form.get('id') ?? '');
  const back = `/business/tables?branch=${encodeURIComponent(String(form.get('branchId') ?? ''))}`;
  const ids = (field: string) => String(form.get(field) ?? '').split(',').filter((value) => UUID.test(value));
  const name = readName(String(form.get('name') ?? ''));
  if (!UUID.test(id) || name === null) {
    redirect(`${back}&failed=invalid`);
  }
  const checked = form.getAll('product').map(String).filter((value) => UUID.test(value));
  const productIds = mergeStationProducts(ids('current'), ids('shown'), checked);
  const result = await (await getBusinessApi()).updateStation(id, { name, productIds, active: form.get('active') !== 'false' });
  redirect(result.ok ? `${back}&saved=1` : `${back}&failed=${failure(result.status)}`);
}
