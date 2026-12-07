import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import type { ReceivingLine, ReceivingSheet } from '../../shared/purchase-receipt';
import type { PurchasingApi } from '../../shared/supplier-order';
import { describeDifference, readTypedLine, ReceiveOrderScreen } from './ReceiveOrderScreen';

const ORDER_ID = '019a5f2e-7c40-7b1a-9d2e-cccccccccc01';

const TAPE: ReceivingLine = {
  lineNumber: 1,
  productId: '019a5f2e-7c40-7b1a-9d2e-bbbbbbbbbbb1',
  description: 'Cinta métrica 5 m',
  supplierCode: 'CM-5',
  unit: 'piece',
  orderedMilli: 10_000,
  receivedMilli: 4_000,
  pendingMilli: 6_000,
  estimatedCostE6: 50_000_000,
};

const CABLE: ReceivingLine = { ...TAPE, lineNumber: 2, productId: '019a5f2e-7c40-7b1a-9d2e-bbbbbbbbbbb2', description: 'Cable THW', unit: 'meter', orderedMilli: 100_000, receivedMilli: 0, pendingMilli: 100_000, estimatedCostE6: null };

const SHEET: ReceivingSheet = {
  orderId: ORDER_ID,
  orderFolio: 7,
  supplierId: '019a5f2e-7c40-7b1a-9d2e-aaaaaaaaaaa1',
  supplierName: 'Ferretera del Centro',
  lines: [TAPE, CABLE],
  receipts: [{ id: '019a5f2e-7c40-7b1a-9d2e-dddddddddd01', folio: 1, documentFolio: 'REM-1', receivedAt: '2026-12-01T16:00:00.000Z', lineCount: 1, totalCents: 20_000 }],
  state: 'partial',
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
    receivingSheet: vi.fn(() => Promise.resolve({ status: 'ready' as const, sheet: SHEET })),
    recordReceipt: vi.fn(() =>
      Promise.resolve({
        status: 'recorded' as const,
        receipt: { id: '019a5f2e-7c40-7b1a-9d2e-dddddddddd02', folio: 2, documentFolio: 'FAC-9', receivedAt: '2026-12-06T16:00:00.000Z', lineCount: 1, totalCents: 31_500 },
        differences: [{ kind: 'cost' as const, lineNumber: 1, description: 'Cinta métrica 5 m', estimatedCostE6: 50_000_000, unitCostE6: 52_500_000, changeBasisPoints: 500 }],
        state: 'complete' as const,
      }),
    ),
    ...overrides,
  } as PurchasingApi;
}

describe('receiving goods against an order (F2-13)', () => {
  it('starts each line with what is missing at the cost of the order, and records what really arrived', async () => {
    const api = apiWith();
    render(<ReceiveOrderScreen api={api} isOwner orderId={ORDER_ID} onBack={vi.fn()} />);

    const tape = await screen.findByRole<HTMLInputElement>('textbox', { name: 'Llegó de Cinta métrica 5 m' });
    expect(tape.value).toBe('6');
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Costo real de Cinta métrica 5 m' }).value).toBe('50.00');
    expect(screen.getByText(/REC-0001 .* REM-1/)).toBeTruthy();

    // The cable did not come: it stays pending. The tape came at another cost.
    fireEvent.change(screen.getByRole('textbox', { name: 'Llegó de Cable THW' }), { target: { value: '' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Costo real de Cinta métrica 5 m' }), { target: { value: '52.50' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Folio de factura o remisión (opcional)' }), { target: { value: 'FAC-9' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Subtotal del documento antes de IVA (opcional)' }), { target: { value: '315' } });
    fireEvent.keyDown(document.body, { key: 'F2' });

    await waitFor(() =>
      expect(api.recordReceipt).toHaveBeenCalledWith({
        orderId: ORDER_ID,
        documentFolio: 'FAC-9',
        documentSubtotalCents: 31_500,
        lines: [{ lineNumber: 1, quantityMilli: 6_000, unitCostE6: 52_500_000 }],
      }),
    );
    expect(await screen.findByText(/REC-0002 entró al inventario por \$315.00 antes de IVA\. El pedido quedó completo\./)).toBeTruthy();
    expect(screen.getByText('Cinta métrica 5 m: el costo subió de $50.00 a $52.50 (5.00 %).')).toBeTruthy();
  });

  it('asks for the real cost of a line that came without one, and for the PIN of an owner from a cashier', async () => {
    const api = apiWith();
    render(<ReceiveOrderScreen api={api} isOwner={false} orderId={ORDER_ID} onBack={vi.fn()} />);
    await screen.findByRole('textbox', { name: 'Llegó de Cable THW' });

    fireEvent.keyDown(document.body, { key: 'F2' });
    expect(await screen.findByText('Escribe el costo real, antes de IVA.')).toBeTruthy();
    fireEvent.change(screen.getByRole('textbox', { name: 'Costo real de Cable THW' }), { target: { value: '8' } });
    fireEvent.keyDown(document.body, { key: 'F2' });
    expect(await screen.findByText('Pídele al dueño que escriba su PIN.')).toBeTruthy();
    expect(api.recordReceipt).not.toHaveBeenCalled();
  });

  it('reads a line and says each difference in words', () => {
    expect(readTypedLine(TAPE, { quantity: '0', cost: '' })).toEqual({ ok: true, line: null, totalCents: 0 });
    expect(readTypedLine(TAPE, { quantity: '1.5', cost: '50' })).toEqual({ ok: false, problem: 'Las piezas van enteras.' });
    expect(readTypedLine(CABLE, { quantity: '2.5', cost: '8' })).toEqual({ ok: true, line: { lineNumber: 2, quantityMilli: 2_500, unitCostE6: 8_000_000 }, totalCents: 2_000 });
    expect(describeDifference({ kind: 'short', lineNumber: 1, description: 'Cinta', unit: 'piece', missingMilli: 2_000 })).toBe('Cinta: faltaron 2 pza.');
    expect(describeDifference({ kind: 'document', documentSubtotalCents: 100_000, totalCents: 120_000 })).toBe('El documento dice $1,000.00 antes de IVA y lo recibido suma $1,200.00.');
  });
});
