import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { PurchasingApi } from '../../shared/supplier-order';
import type { Payable, PayablesReport, SupplierStatement } from '../../shared/supplier-payable';
import { amountText, describeDue, PayablesScreen, readPaymentAmount } from './PayablesScreen';

const SUPPLIER_ID = '019a5f2e-7c40-7b1a-9d2e-aaaaaaaaaaa1';
const RECEIPT_ID = '019a5f2e-7c40-7b1a-9d2e-dddddddddd01';

const PAYABLE: Payable = {
  receiptId: RECEIPT_ID,
  receiptFolio: 1,
  orderFolio: 7,
  documentFolio: 'FAC-1234',
  supplierId: SUPPLIER_ID,
  supplierName: 'Ferretera del Centro',
  receivedDay: '2026-11-01',
  dueDay: '2026-12-01',
  amountCents: 80_388,
  paidCents: 0,
  balanceCents: 80_388,
  daysOverdue: 5,
  bucket: 'days_1_30',
};

const REPORT: PayablesReport = {
  asOfDay: '2026-12-06',
  suppliers: [{ supplierId: SUPPLIER_ID, supplierName: 'Ferretera del Centro', buckets: { current: 0, days_1_30: 80_388, days_31_60: 0, days_61_90: 0, over_90: 0 }, balanceCents: 80_388 }],
  totals: { current: 0, days_1_30: 80_388, days_31_60: 0, days_61_90: 0, over_90: 0 },
  balanceCents: 80_388,
};

const STATEMENT: SupplierStatement = {
  supplierId: SUPPLIER_ID,
  supplierName: 'Ferretera del Centro',
  paymentTermsDays: 30,
  openPayables: [PAYABLE],
  rows: [{ kind: 'receipt', occurredAt: '2026-11-01T16:00:00.000Z', description: 'REC-0001 · PED-0007 · FAC-1234', chargeCents: 80_388, paymentCents: 0, balanceCents: 80_388 }],
  balanceCents: 80_388,
};

afterEach(cleanup);

function apiWith(overrides: Partial<PurchasingApi> = {}): PurchasingApi {
  return {
    payablesReport: vi.fn(() => Promise.resolve(REPORT)),
    supplierStatement: vi.fn(() => Promise.resolve(STATEMENT)),
    paySupplier: vi.fn(() => Promise.resolve({ status: 'paid' as const, payable: { ...PAYABLE, paidCents: 50_000, balanceCents: 30_388 } })),
    ...overrides,
  } as PurchasingApi;
}

describe('accounts payable (F2-14)', () => {
  it('shows the aging, opens the statement of a supplier and pays a receipt from the drawer', async () => {
    const api = apiWith();
    render(<PayablesScreen api={api} isOwner onBack={vi.fn()} />);

    expect(await screen.findByRole('table', { name: 'Antigüedad de saldos' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Ferretera del Centro' }));
    expect(await screen.findByText('vencida hace 5 días')).toBeTruthy();
    expect(screen.getByText('REC-0001 · PED-0007 · FAC-1234')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Pagar REC-0001' }));
    const amount = screen.getByRole<HTMLInputElement>('textbox', { name: 'Importe' });
    expect(amount.value).toBe('803.88');
    fireEvent.change(amount, { target: { value: '500' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Forma de pago' }), { target: { value: 'cash' } });
    fireEvent.keyDown(document.body, { key: 'F2' });

    await waitFor(() => expect(api.paySupplier).toHaveBeenCalledWith({ receiptId: RECEIPT_ID, amountCents: 50_000, method: 'cash', reference: null }));
    expect(await screen.findByText('Listo: $500.00 a REC-0001, salieron de la caja. Quedan $303.88.')).toBeTruthy();
  });

  it('says to open the drawer to pay cash, and asks a cashier for the PIN of an owner', async () => {
    const api = apiWith({ paySupplier: vi.fn(() => Promise.resolve({ status: 'no_session' as const })) });
    render(<PayablesScreen api={api} isOwner={false} onBack={vi.fn()} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Ferretera del Centro' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Pagar REC-0001' }));

    fireEvent.keyDown(document.body, { key: 'F2' });
    expect(await screen.findByText('Pídele al dueño que escriba su PIN.')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('PIN del dueño'), { target: { value: '4321' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Forma de pago' }), { target: { value: 'cash' } });
    fireEvent.keyDown(document.body, { key: 'F2' });
    expect(await screen.findByText(/abre la caja primero/)).toBeTruthy();
  });

  it('reads amounts and says when a payable is due', () => {
    expect(amountText(80_388)).toBe('803.88');
    expect(amountText(5)).toBe('0.05');
    expect(readPaymentAmount('803.89', 80_388)).toEqual({ ok: false, problem: 'Solo se deben $803.88 de esa recepción.' });
    expect(readPaymentAmount('0', 80_388).ok).toBe(false);
    expect(readPaymentAmount('abc', 80_388).ok).toBe(false);
    expect(readPaymentAmount('100.5', 80_388)).toEqual({ ok: true, amountCents: 10_050 });
    expect(describeDue({ dueDay: '2026-12-31', daysOverdue: -25 })).toBe('vence el 2026-12-31');
    expect(describeDue({ dueDay: '2026-12-06', daysOverdue: 0 })).toBe('vence hoy');
    expect(describeDue({ dueDay: '2026-12-05', daysOverdue: 1 })).toBe('vencida hace 1 día');
  });
});
