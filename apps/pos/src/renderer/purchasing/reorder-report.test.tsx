import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import type { PurchasingApi, ReorderLine, ReorderReport } from '../../shared/supplier-order';
import { signedQuantity } from './ReorderReportScreen';
import { SupplierOrderDialog } from './SupplierOrderDialog';

const CENTRAL = '019a5f2e-7c40-7b1a-9d2e-aaaaaaaaaaa1';
const NORTH = '019a5f2e-7c40-7b1a-9d2e-aaaaaaaaaaa2';

const TAPE: ReorderLine = {
  productId: '019a5f2e-7c40-7b1a-9d2e-bbbbbbbbbbb1',
  name: 'Cinta métrica 5 m',
  unit: 'piece',
  stockMilli: 4_000,
  minimumMilli: 2_000,
  reorderPointMilli: 5_000,
  maximumMilli: 20_000,
  suggestedMilli: 16_000,
  urgent: false,
  dailySalesMilli: 1_000,
  daysOfStock: 4,
  supplierCode: 'CM-5',
  unitCostE6: 50_000_000,
  lineTotalCents: 80_000,
  inDraft: false,
};

const REPORT: ReorderReport = {
  lowCount: 3,
  groups: [
    { supplierId: CENTRAL, supplierName: 'Ferretera del Centro', paymentTermsDays: 30, leadTimeDays: 3, lines: [TAPE], totalCents: 80_000 },
    {
      supplierId: NORTH,
      supplierName: 'Distribuidora del Norte',
      paymentTermsDays: 0,
      leadTimeDays: null,
      lines: [{ ...TAPE, productId: '019a5f2e-7c40-7b1a-9d2e-bbbbbbbbbbb2', name: 'Clavo 2 pulgadas', stockMilli: -2_000, urgent: true, inDraft: true }],
      totalCents: 80_000,
    },
    { supplierId: null, supplierName: null, paymentTermsDays: null, leadTimeDays: null, lines: [{ ...TAPE, productId: '019a5f2e-7c40-7b1a-9d2e-bbbbbbbbbbb3', name: 'Foco LED', lineTotalCents: null }], totalCents: 0 },
  ],
};

beforeAll(() => {
  // jsdom has no modal dialogs.
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.setAttribute('open', '');
  };
});

afterEach(cleanup);

function apiWith(overrides: Partial<PurchasingApi> = {}): PurchasingApi {
  return {
    listSuppliers: vi.fn(() => Promise.resolve([])),
    listOrders: vi.fn(() => Promise.resolve([])),
    getOrder: vi.fn(() => Promise.resolve(null)),
    reorderReport: vi.fn(() => Promise.resolve(REPORT)),
    createSuggestedOrders: vi.fn(() => Promise.resolve({ status: 'created' as const, orders: [{ orderId: '019a5f2e-7c40-7b1a-9d2e-cccccccccc01', folio: 7, supplierName: 'Ferretera del Centro', added: 1 }] })),
    ...overrides,
  } as PurchasingApi;
}

async function openReorder(api: PurchasingApi, isOwner = true): Promise<void> {
  render(<SupplierOrderDialog api={api} isOwner={isOwner} onClose={vi.fn()} />);
  await screen.findByRole('button', { name: /Reorden/ });
  fireEvent.keyDown(document.body, { key: 'F4' });
  await screen.findByRole('heading', { name: 'Reorden' });
}

describe('the reorder report (F2-12)', () => {
  it('shows each supplier with its terms, and the products nobody sells apart', async () => {
    await openReorder(apiWith());

    const central = await screen.findByRole('region', { name: 'Ferretera del Centro' });
    expect(within(central).getByText('Ferretera del Centro · 30 días de crédito · entrega en 3 días')).toBeTruthy();
    expect(within(central).getByText('4 días')).toBeTruthy();
    const north = screen.getByRole('region', { name: 'Distribuidora del Norte' });
    expect(within(north).getByText(/Clavo 2 pulgadas · urgente · ya en borrador/)).toBeTruthy();
    expect(within(north).getByText('−2 pza')).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Sin proveedor' })).toBeTruthy();
    expect(screen.getByText('sin costo')).toBeTruthy();
  });

  it('creates the drafts of the suppliers that are marked, and offers to open them', async () => {
    const api = apiWith();
    await openReorder(api);
    await screen.findByRole('region', { name: 'Ferretera del Centro' });

    // A supplier whose low products are all in a draft starts unmarked.
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: /Distribuidora del Norte/ }).checked).toBe(false);
    fireEvent.keyDown(document.body, { key: 'F2' });

    await waitFor(() => expect(api.createSuggestedOrders).toHaveBeenCalledWith({ supplierIds: [CENTRAL] }));
    expect(await screen.findByRole('button', { name: 'PED-0007 · Ferretera del Centro · 1 productos' })).toBeTruthy();
  });

  it('asks a cashier for the PIN of an owner before creating anything', async () => {
    const api = apiWith();
    await openReorder(api, false);
    await screen.findByRole('region', { name: 'Ferretera del Centro' });

    fireEvent.keyDown(document.body, { key: 'F2' });
    expect(await screen.findByText('Pídele al dueño que escriba su PIN.')).toBeTruthy();
    expect(api.createSuggestedOrders).not.toHaveBeenCalled();
  });

  it('writes a stock below zero with its sign', () => {
    expect(signedQuantity(-2_500, 'meter')).toBe(`−${signedQuantity(2_500, 'meter')}`);
  });
});
