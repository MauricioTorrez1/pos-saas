// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PanelConfig } from '@/lib/config';
import { createInvoicingApi } from '@/lib/invoicing/invoicing-api';
import { parsePesosToCents, paymentFailureMessage } from '@/lib/invoicing/messages';
import {
  EMPTY_PAYMENT_STATE,
  type InvoiceRow,
  type PaymentActionState,
  type PaymentView,
} from '@/lib/invoicing/types';
import { InvoiceList } from './invoice-list';
import { PaymentForm, PaymentList } from './payment-forms';

afterEach(cleanup);

type PaymentAction = (previous: PaymentActionState, data: FormData) => Promise<PaymentActionState>;

const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const PPD_INVOICE: InvoiceRow = {
  id: '01900000-0000-7000-8000-000000000001',
  saleId: '01900000-0000-7000-8000-0000000000aa',
  folio: 101,
  status: 'stamped',
  receiverTaxId: 'ABC010203AB1',
  fiscalUuid: '11111111-1111-4111-8111-111111111111',
  totalCents: 11600,
  replacesInvoiceId: null,
  superseded: false,
  cancellationStatus: null,
  cancellationMotive: null,
  createdAt: '2026-11-20T12:00:00Z',
  paymentMethod: 'PPD',
  balanceCents: 6600,
};

const PAYMENT: PaymentView = {
  id: '01900000-0000-7000-8000-0000000000cc',
  invoiceId: PPD_INVOICE.id,
  folio: 101,
  installment: 1,
  amountCents: 5000,
  previousBalanceCents: 11600,
  paymentForm: '03',
  paidAt: '2026-11-25T18:00:00Z',
  status: 'stamped',
  fiscalUuid: '33333333-3333-4333-8333-333333333333',
  errorCode: null,
  cancellationStatus: null,
};

function failed(problem: Record<string, unknown>, status = 422) {
  return { ok: false as const, status, detail: null, problem };
}

describe('InvoiceList with invoices paid later', () => {
  it('shows what is owed and lets a manager register a payment, but not on a paid invoice', () => {
    const paid: InvoiceRow = { ...PPD_INVOICE, id: '01900000-0000-7000-8000-000000000002', folio: 102, balanceCents: 0 };
    render(
      <InvoiceList
        invoices={[PPD_INVOICE, paid]}
        mayCancel={false}
        cancelAction={vi.fn()}
        replaceAction={vi.fn()}
        paymentAction={vi.fn()}
      />,
    );

    expect(screen.getByText(/A crédito: se deben \$66\.00/)).toBeTruthy();
    expect(screen.getByText(/A crédito: pagada/)).toBeTruthy();
    expect(screen.getAllByText('Registrar pago')).toHaveLength(1);
    expect((screen.getByLabelText('Importe recibido (pesos)') as HTMLInputElement).value).toBe('66.00');
    expect(screen.queryByText('Cancelar')).toBeNull();
  });
});

describe('PaymentForm', () => {
  it('keeps the payment id only while the outcome is unknown', async () => {
    const action = vi
      .fn<PaymentAction>()
      .mockResolvedValueOnce({ ...EMPTY_PAYMENT_STATE, error: 'Facturapi no respondió', keepPaymentId: true })
      .mockResolvedValueOnce({ ...EMPTY_PAYMENT_STATE, done: 'Pago 1 timbrado' })
      .mockResolvedValueOnce({ ...EMPTY_PAYMENT_STATE, done: 'Pago 2 timbrado' });
    render(<PaymentForm action={action} invoiceId={PPD_INVOICE.id} folio={101} balanceCents={6600} />);
    const submit = screen.getByRole('button', { name: 'Timbrar el complemento de pago' }) as HTMLButtonElement;
    await waitFor(() => expect(submit.disabled).toBe(false));

    fireEvent.change(screen.getByLabelText('Importe recibido (pesos)'), { target: { value: '50' } });
    fireEvent.click(submit);
    await screen.findByRole('alert');
    fireEvent.click(submit);
    await screen.findByText('Pago 1 timbrado');
    await waitFor(() => expect(submit.disabled).toBe(false));
    fireEvent.click(submit);
    await screen.findByText('Pago 2 timbrado');

    const ids = action.mock.calls.map((call) => call[1].get('paymentId') as string);
    expect(ids[0]).toMatch(UUID_V7);
    expect(ids[1]).toBe(ids[0]);
    expect(ids[2]).not.toBe(ids[1]);
    expect(action.mock.calls[0]![1].get('amount')).toBe('50');
    expect(action.mock.calls[0]![1].get('paymentForm')).toBe('03');
    expect(action.mock.calls[0]![1].get('invoiceId')).toBe(PPD_INVOICE.id);
  });
});

describe('PaymentList', () => {
  it('lets only the owner cancel a complement, with motives 02 and 03', () => {
    const { unmount } = render(<PaymentList payments={[PAYMENT]} mayCancel cancelAction={vi.fn()} />);
    expect(screen.getByText(/Timbrado · Vigente/)).toBeTruthy();
    const motives = [...(screen.getByLabelText('Motivo del SAT') as HTMLSelectElement).options].map((option) => option.value);
    expect(motives).toEqual(['02', '03']);
    expect((screen.getByLabelText('Motivo del SAT') as HTMLSelectElement).value).toBe('02');
    unmount();

    render(<PaymentList payments={[PAYMENT]} mayCancel={false} cancelAction={vi.fn()} />);
    expect(screen.queryByText('Cancelar')).toBeNull();
  });

  it('says so when there are no payments yet', () => {
    render(<PaymentList payments={[]} mayCancel cancelAction={vi.fn()} />);
    expect(screen.getByText('Todavía no hay pagos de facturas a crédito.')).toBeTruthy();
  });
});

describe('payments API and messages', () => {
  it('posts the payment under its invoice and cancels a complement under /invoices/payments', async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify(PAYMENT), { status: 201 }));
    const api = createInvoicingApi({ coreApiUrl: 'http://core.test' } as unknown as PanelConfig, 'token', fetcher as unknown as typeof fetch);

    await api.registerPayment(PPD_INVOICE.id, { paymentId: PAYMENT.id, amountCents: 5000, paymentForm: '03', paidAt: null });
    await api.cancel('payment', PAYMENT.id, '02', null);

    const [payUrl, payInit] = fetcher.mock.calls[0] as unknown as [URL, RequestInit];
    expect(payUrl.pathname).toBe(`/invoices/${PPD_INVOICE.id}/payments`);
    expect(JSON.parse(payInit.body as string)).toEqual({ paymentId: PAYMENT.id, amountCents: 5000, paymentForm: '03', paidAt: null });
    const [cancelUrl] = fetcher.mock.calls[1] as unknown as [URL];
    expect(cancelUrl.pathname).toBe(`/invoices/payments/${PAYMENT.id}/cancel`);
  });

  it('reads pesos as integer cents', () => {
    expect(parsePesosToCents('$1,160.5')).toBe(116050);
    expect(parsePesosToCents('66')).toBe(6600);
    expect(parsePesosToCents('0')).toBeNull();
    expect(parsePesosToCents('1.234')).toBeNull();
    expect(parsePesosToCents('abc')).toBeNull();
  });

  it('turns the codes of the core into sentences', () => {
    expect(paymentFailureMessage(failed({ code: 'exceeds_balance' }))).toContain('mayor que lo que se debe');
    expect(paymentFailureMessage(failed({ code: 'not_ppd' }))).toContain('PUE');
    expect(paymentFailureMessage(failed({ code: 'has_payments' }, 409))).toContain('complementos de pago');
    expect(paymentFailureMessage(failed({}, 403))).toContain('dueño y el encargado');
    expect(paymentFailureMessage(failed({ code: 'outcome_unknown' }, 503))).toContain('no respondió');
  });
});
