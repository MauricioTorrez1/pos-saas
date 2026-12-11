import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import type { OrderReviewApi, OrderReviewSchedule, ReviewItem, ReviewSheet } from '../../shared/order-review';
import type { OrderCandidate, PurchasingApi, Supplier } from '../../shared/supplier-order';
import { ProductReorderLevel } from '../products/ProductReorderLevel';
import { OrderReviewDialog, defaultQuantityOf, defaultSupplierOf, resumeIndex } from './OrderReviewDialog';
import { describeSchedule, OrderReviewSettings, toggleDay } from './OrderReviewSettings';

const NORTH: Supplier = { id: '0190f0d0-0000-7000-8000-000000000101', name: 'Distribuidora del Norte', contact: null, notes: null, isActive: true, paymentTermsDays: 0, leadTimeDays: null, revision: 1 };
const CENTRAL: Supplier = { ...NORTH, id: '0190f0d0-0000-7000-8000-000000000102', name: 'Ferretera del Centro' };
const MONDAYS: OrderReviewSchedule = { weekdays: [1], supplierDays: [], audience: 'owner', moment: 'cash_open' };

function item(name: string, productId: string, overrides: Partial<ReviewItem> = {}): ReviewItem {
  return {
    productId,
    name,
    unit: 'piece',
    stockMilli: 2_000,
    minimumMilli: 3_000,
    reorderPointMilli: null,
    maximumMilli: 10_000,
    reason: 'low',
    suggestedMilli: 8_000,
    suggestionBasis: 'to_maximum',
    offers: [{ supplierId: NORTH.id, supplierName: NORTH.name, supplierCode: 'N-55', listCostE6: 45_000_000, costWithVatE6: 52_200_000 }],
    productCostWithVatE6: null,
    lastSoldAt: '2026-12-10T18:00:00.000Z',
    answer: null,
    ...overrides,
  };
}

const TAPE = item('Cinta métrica 5 m', '0190f0d0-0000-7000-8000-000000000001');
const CABLE = item('Cable THW calibre 12', '0190f0d0-0000-7000-8000-000000000002', { unit: 'meter' });
const SHEET: ReviewSheet = { day: '2026-12-14', scope: { kind: 'all' }, items: [CABLE, TAPE], missingItems: [{ description: 'Taquete 1/4', timesAsked: 3, lastAskedAt: '2026-12-13T18:00:00.000Z' }] };

function reviewApi(overrides: Partial<OrderReviewApi> = {}): OrderReviewApi {
  return {
    orderReviewStatus: () => Promise.resolve({ day: '2026-12-14', weekday: 1, schedule: MONDAYS, scope: { kind: 'all' }, finished: false, pendingCount: 2, answeredCount: 0 }),
    orderReviewSheet: () => Promise.resolve(SHEET),
    answerOrderReview: (request) =>
      Promise.resolve(
        request.decision === 'order'
          ? { status: 'ordered', supplierName: NORTH.name, answer: { decision: 'order', supplierId: request.supplierId, quantityMilli: request.quantityMilli, orderId: 'order-1', folio: 3 } }
          : { status: 'skipped', answer: { decision: 'skip', supplierId: null, quantityMilli: null, orderId: null, folio: null } },
      ),
    finishOrderReview: (day) =>
      Promise.resolve({
        status: 'finished',
        summary: { day, ordered: 1, skipped: 1, unanswered: 0, drafts: [{ orderId: 'order-1', folio: 3, supplierName: NORTH.name, addedToday: 1, lineCount: 1, totalCents: 41_760, isDraft: true }] },
      }),
    saveOrderReviewSchedule: (request) => Promise.resolve({ status: 'saved', schedule: request.schedule }),
    ...overrides,
  };
}

beforeAll(() => {
  // jsdom has no modal dialogs.
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.setAttribute('open', '');
  };
});

afterEach(cleanup);

describe('the helpers of the review (E1-70)', () => {
  it('resumes at the first product without an answer, and offers what was answered before', () => {
    const answered = item('A', 'a', { answer: { decision: 'order', supplierId: 'central', quantityMilli: 4_000, orderId: 'o', folio: 1 } });
    expect(resumeIndex([answered, TAPE])).toBe(1);
    expect(resumeIndex([answered])).toBe(1);
    expect(defaultSupplierOf(answered)).toBe('central');
    expect(defaultQuantityOf(answered)).toBe('4');
    expect(defaultSupplierOf(TAPE)).toBe(NORTH.id);
    expect(defaultSupplierOf(item('B', 'b', { offers: [] }))).toBe('');
  });

  it('ticks days in order and says the schedule in words', () => {
    expect(toggleDay([4], 1, true)).toEqual([1, 4]);
    expect(toggleDay([1, 4], 1, false)).toEqual([4]);
    expect(describeSchedule({ ...MONDAYS, weekdays: [1, 4], supplierDays: [{ supplierId: NORTH.id, weekdays: [3] }] }, [NORTH])).toBe(
      'Se pregunta al dueño, al abrir la caja: todo lo que falta los lunes, jueves; lo de Distribuidora del Norte los miércoles.',
    );
    expect(describeSchedule({ ...MONDAYS, weekdays: [] }, [])).toContain('no pregunta sola');
  });
});

describe('the review screen (E1-70)', () => {
  it('goes one product at a time: «Sí, pedir» with Enter adds it, «No pedir» with Esc skips it, then shows the drafts', async () => {
    const answerOrderReview = vi.fn(reviewApi().answerOrderReview);
    const onOpenOrder = vi.fn();
    render(<OrderReviewDialog api={reviewApi({ answerOrderReview })} listSuppliers={() => Promise.resolve([NORTH, CENTRAL])} isOwner onOpenOrder={onOpenOrder} onClose={() => undefined} />);

    expect(await screen.findByRole('heading', { name: 'Cable THW calibre 12' })).toBeTruthy();
    expect(screen.getByLabelText('Avance').textContent).toBe('1 de 2');
    // Meters take decimals; the suggestion fills to the maximum.
    fireEvent.change(screen.getByRole('textbox', { name: 'Cantidad a pedir' }), { target: { value: '12.5' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Proveedor' }), { target: { value: CENTRAL.id } });
    fireEvent.keyDown(window, { key: 'Enter' });
    await screen.findByRole('heading', { name: 'Cinta métrica 5 m' });
    expect(answerOrderReview).toHaveBeenLastCalledWith({ day: '2026-12-14', productId: CABLE.productId, decision: 'order', supplierId: CENTRAL.id, quantityMilli: 12_500 });
    expect(screen.getByLabelText('Datos del producto').textContent).toContain('$52.20');

    fireEvent.keyDown(window, { key: 'Escape' });
    await screen.findByText(/Ya contestaste los 2 productos/);
    expect(answerOrderReview).toHaveBeenLastCalledWith(expect.objectContaining({ productId: TAPE.productId, decision: 'skip' }));

    // «Atrás» goes to the last one again, with what was answered.
    fireEvent.keyDown(window, { key: 'F3' });
    expect(await screen.findByText(/Ya contestaste: No pedir/)).toBeTruthy();

    fireEvent.keyDown(window, { key: 'F2' });
    const drafts = await screen.findByRole('table', { name: 'Pedidos listos para enviar' });
    expect(drafts.textContent).toContain('Distribuidora del Norte');
    expect(screen.getByRole('list', { name: 'Faltantes de la bitácora' }).textContent).toContain('Taquete 1/4 · 3 veces');
    fireEvent.click(screen.getByRole('button', { name: 'Revisar y enviar PED-0003' }));
    expect(onOpenOrder).toHaveBeenCalledWith('order-1');
  });

  it('resumes where the review was left and asks a cashier for the PIN of the owner to order', async () => {
    const answered = { ...CABLE, answer: { decision: 'skip' as const, supplierId: null, quantityMilli: null, orderId: null, folio: null } };
    const answerOrderReview = vi.fn<OrderReviewApi['answerOrderReview']>(() => Promise.resolve({ status: 'authorization_required' }));
    render(
      <OrderReviewDialog
        api={reviewApi({ orderReviewSheet: () => Promise.resolve({ ...SHEET, items: [answered, TAPE] }), answerOrderReview })}
        listSuppliers={() => Promise.resolve([NORTH])}
        isOwner={false}
        onOpenOrder={() => undefined}
        onClose={() => undefined}
      />,
    );
    expect(await screen.findByRole('heading', { name: 'Cinta métrica 5 m' })).toBeTruthy();
    expect(screen.getByLabelText('Avance').textContent).toBe('2 de 2');
    fireEvent.click(screen.getByRole('button', { name: /Sí, pedir/ }));
    expect(await screen.findByText(/pídele al dueño que escriba su PIN/)).toBeTruthy();
    expect(answerOrderReview).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('PIN del dueño'), { target: { value: '9999' } });
    fireEvent.click(screen.getByRole('button', { name: /Sí, pedir/ }));
    await waitFor(() => expect(answerOrderReview).toHaveBeenCalledWith(expect.objectContaining({ ownerPin: '9999', quantityMilli: 8_000 })));
    expect(await screen.findByText('Pídele al dueño que escriba su PIN.')).toBeTruthy();
  });

  it('says so when nothing is low', async () => {
    render(<OrderReviewDialog api={reviewApi({ orderReviewSheet: () => Promise.resolve({ ...SHEET, items: [] }) })} listSuppliers={() => Promise.resolve([])} isOwner onOpenOrder={() => undefined} onClose={() => undefined} />);
    expect(await screen.findByText(/No hace falta pedir nada hoy/)).toBeTruthy();
  });
});

describe('the settings of the order day (E1-70)', () => {
  it('saves the weekdays, whom it asks, when, and the days of a supplier', async () => {
    const saveOrderReviewSchedule = vi.fn(reviewApi().saveOrderReviewSchedule);
    render(<OrderReviewSettings api={reviewApi({ saveOrderReviewSchedule })} suppliers={[NORTH]} isOwner onBack={() => undefined} />);
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Jueves' }));
    fireEvent.change(screen.getByRole('combobox', { name: '¿A quién le pregunta?' }), { target: { value: 'everyone' } });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Miércoles para Distribuidora del Norte' }));
    fireEvent.keyDown(window, { key: 'F2' });
    await screen.findByText('Listo. Los días de pedido quedaron guardados.');
    expect(saveOrderReviewSchedule).toHaveBeenCalledWith({ schedule: { weekdays: [1, 4], supplierDays: [{ supplierId: NORTH.id, weekdays: [3] }], audience: 'everyone', moment: 'cash_open' } });
  });
});

describe('the minimum in the product panel (E1-70)', () => {
  const LEVEL: OrderCandidate = {
    productId: TAPE.productId,
    name: TAPE.name,
    unit: 'piece',
    barcode: null,
    stockMilli: 2_000,
    estimatedCostE6: null,
    supplierCodes: [],
    minimumMilli: null,
    reorderPointMilli: null,
    maximumMilli: null,
    suggestedMilli: null,
    matchedBy: 'name',
  };

  it('saves the minimum and the maximum of F2-12 in pieces, and refuses a fraction of a piece', async () => {
    const setReorderLevel = vi.fn<PurchasingApi['setReorderLevel']>((request) => Promise.resolve({ status: 'saved', candidate: { ...LEVEL, minimumMilli: request.minimumMilli, maximumMilli: request.maximumMilli } }));
    const api = { reorderLevelOf: () => Promise.resolve(LEVEL), setReorderLevel } as unknown as PurchasingApi;
    render(<ProductReorderLevel api={api} productId={TAPE.productId} unit="piece" isOwner ownerPin="" />);
    expect(await screen.findByText(/Sin mínimo: solo sale/)).toBeTruthy();
    const minimum = screen.getByRole('textbox', { name: 'Mínimo de piezas (aviso de faltante)' });
    fireEvent.change(minimum, { target: { value: '3' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Máximo (hasta dónde pedir, opcional)' }), { target: { value: '2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar mínimo' }));
    expect(await screen.findByText('El máximo va arriba del mínimo y del punto de reorden.')).toBeTruthy();
    fireEvent.change(screen.getByRole('textbox', { name: 'Máximo (hasta dónde pedir, opcional)' }), { target: { value: '10' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar mínimo' }));
    expect(await screen.findByText(/Con 3 pzas o menos|Con 3 .* o menos/)).toBeTruthy();
    expect(setReorderLevel).toHaveBeenCalledWith({ productId: TAPE.productId, minimumMilli: 3_000, reorderPointMilli: null, maximumMilli: 10_000 });
  });

  it('takes decimals for a product sold by the kilogram', async () => {
    const api = { reorderLevelOf: () => Promise.resolve({ ...LEVEL, unit: 'kilogram', minimumMilli: 2_500 }) } as unknown as PurchasingApi;
    render(<ProductReorderLevel api={api} productId={TAPE.productId} unit="kilogram" isOwner ownerPin="" />);
    const minimum = await screen.findByRole('textbox', { name: /Mínimo en .* \(aviso de faltante\)/ });
    await waitFor(() => expect((minimum as HTMLInputElement).value).toBe('2.5'));
  });
});
