import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { CountReview, CountSheet } from '../../shared/cycle-count';
import type { PurchasingApi } from '../../shared/supplier-order';
import { CycleCountScreen, readCounted, readCountSize } from './CycleCountScreen';
import { LevelsScreen, readTypedLevels } from './LevelsScreen';

const COUNT_ID = '019a5f2e-7c40-7b1a-9d2e-eeeeeeeeee01';
const HAMMER = '019a5f2e-7c40-7b1a-9d2e-bbbbbbbbbbb1';
const NAILS = '019a5f2e-7c40-7b1a-9d2e-bbbbbbbbbbb2';

const SHEET: CountSheet = {
  id: COUNT_ID,
  folio: 3,
  startedAt: '2026-12-07T16:00:00.000Z',
  lines: [
    { lineNumber: 1, productId: HAMMER, name: 'Martillo', unit: 'piece', barcode: '750100', countedMilli: null },
    { lineNumber: 2, productId: NAILS, name: 'Clavo', unit: 'kilogram', barcode: null, countedMilli: null },
  ],
};

const REVIEW: CountReview = {
  id: COUNT_ID,
  folio: 3,
  startedAt: SHEET.startedAt,
  lines: [
    { lineNumber: 1, productId: HAMMER, name: 'Martillo', unit: 'piece', expectedMilli: 10_000, countedMilli: 9_000, differenceMilli: -1_000, differenceCents: -12_000, movedSinceStart: false },
    { lineNumber: 2, productId: NAILS, name: 'Clavo', unit: 'kilogram', expectedMilli: 2_000, countedMilli: null, differenceMilli: 0, differenceCents: 0, movedSinceStart: true },
  ],
  netDifferenceCents: -12_000,
};

afterEach(cleanup);

function apiWith(overrides: Partial<PurchasingApi> = {}): PurchasingApi {
  return {
    openCounts: vi.fn(() => Promise.resolve([])),
    startCount: vi.fn(() => Promise.resolve({ status: 'started' as const, sheet: SHEET })),
    countSheet: vi.fn(() => Promise.resolve(SHEET)),
    saveCount: vi.fn(() => Promise.resolve({ status: 'saved' as const, review: REVIEW })),
    approveCount: vi.fn(() => Promise.resolve({ status: 'approved' as const, adjustedLines: 1, netDifferenceCents: -12_000 })),
    discardCount: vi.fn(() => Promise.resolve({ status: 'discarded' as const })),
    levelSheet: vi.fn(() =>
      Promise.resolve([{ productId: HAMMER, name: 'Martillo', unit: 'piece' as const, stockMilli: 1_000, dailySalesMilli: 100, minimumMilli: null, reorderPointMilli: null, maximumMilli: null }]),
    ),
    setReorderLevels: vi.fn(() => Promise.resolve({ status: 'saved' as const, saved: 1 })),
    ...overrides,
  } as PurchasingApi;
}

describe('cycle count screen (F2-16)', () => {
  it('counts blind, reviews the differences and approves them', async () => {
    const api = apiWith();
    render(<CycleCountScreen api={api} isOwner onBack={vi.fn()} />);

    // The open counts load first, and the keys wait for them.
    await waitFor(() => expect(screen.getByRole<HTMLButtonElement>('button', { name: /Empezar conteo/ }).disabled).toBe(false));
    fireEvent.change(screen.getByRole('textbox', { name: 'Buscar' }), { target: { value: 'mar' } });
    fireEvent.keyDown(document.body, { key: 'F2' });
    await waitFor(() => expect(api.startCount).toHaveBeenCalledWith({ selection: 'search', text: 'mar', size: 20 }));
    expect(await screen.findByRole('heading', { name: 'Contar CC-0003' })).toBeTruthy();
    expect(screen.queryByText('10')).toBeNull();

    fireEvent.change(screen.getByRole('textbox', { name: 'Contado de Martillo' }), { target: { value: '9' } });
    fireEvent.keyDown(document.body, { key: 'F2' });
    await waitFor(() => expect(api.saveCount).toHaveBeenCalledWith({ countId: COUNT_ID, lines: [{ lineNumber: 1, countedMilli: 9_000 }, { lineNumber: 2, countedMilli: null }] }));
    expect(await screen.findByText('Clavo · se movió durante el conteo')).toBeTruthy();
    expect(screen.getByText('Diferencia total: −$120.00')).toBeTruthy();

    fireEvent.keyDown(document.body, { key: 'F2' });
    expect(await screen.findByText('CC-0003 quedó aprobado: 1 ajustes por −$120.00.')).toBeTruthy();
    expect(api.approveCount).toHaveBeenCalledWith({ countId: COUNT_ID });
  });

  it('asks a cashier for the PIN of an owner before approving', async () => {
    const api = apiWith({ openCounts: vi.fn(() => Promise.resolve([{ id: COUNT_ID, folio: 3, selection: 'random' as const, criteria: '2', startedAt: SHEET.startedAt, lineCount: 2, countedLines: 1 }])) });
    render(<CycleCountScreen api={api} isOwner={false} onBack={vi.fn()} />);

    fireEvent.click(await screen.findByRole('button', { name: /CC-0003 · 1 de 2 contados/ }));
    await screen.findByRole('textbox', { name: 'Contado de Clavo' });
    fireEvent.keyDown(document.body, { key: 'F2' });
    await screen.findByRole('heading', { name: 'Revisar CC-0003' });
    fireEvent.keyDown(document.body, { key: 'F2' });
    expect(await screen.findByText('Pídele al dueño que escriba su PIN.')).toBeTruthy();
    expect(api.approveCount).not.toHaveBeenCalled();
  });

  it('reads sizes and counted quantities', () => {
    expect(readCountSize('20')).toBe(20);
    expect(readCountSize('0')).toBeNull();
    expect(readCountSize('101')).toBeNull();
    expect(readCounted('', 'piece')).toEqual({ ok: true, milli: null });
    expect(readCounted('2.5', 'kilogram')).toEqual({ ok: true, milli: 2_500 });
    expect(readCounted('1.5', 'piece')).toEqual({ ok: false, problem: 'Las piezas van enteras.' });
  });
});

describe('minimums and maximums screen (F2-16)', () => {
  it('shows the products and saves the levels that changed with one approval', async () => {
    const api = apiWith();
    render(<LevelsScreen api={api} isOwner onBack={vi.fn()} />);

    fireEvent.keyDown(document.body, { key: 'F3' });
    const minimum = await screen.findByRole('textbox', { name: 'Mínimo de Martillo' });
    fireEvent.change(minimum, { target: { value: '2' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'Máximo de Martillo' }), { target: { value: '10' } });
    fireEvent.keyDown(document.body, { key: 'F2' });

    await waitFor(() => expect(api.setReorderLevels).toHaveBeenCalledWith({ levels: [{ productId: HAMMER, minimumMilli: 2_000, reorderPointMilli: null, maximumMilli: 10_000 }] }));
    expect(await screen.findByText('Listo: se guardaron los niveles de 1 producto.')).toBeTruthy();
  });

  it('reads the levels of a product', () => {
    const blank = { minimum: '', reorderPoint: '', maximum: '' };
    expect(readTypedLevels(HAMMER, 'piece', blank)).toEqual({ ok: true, levels: null });
    expect(readTypedLevels(HAMMER, 'piece', { ...blank, minimum: '5', reorderPoint: '3' })).toEqual({ ok: false, problem: 'El punto de reorden no puede quedar abajo del mínimo.' });
    expect(readTypedLevels(HAMMER, 'piece', { ...blank, minimum: '5', maximum: '5' })).toEqual({ ok: false, problem: 'El máximo va arriba del mínimo y del punto de reorden.' });
    expect(readTypedLevels(HAMMER, 'kilogram', { minimum: '1.5', reorderPoint: '2', maximum: '' })).toEqual({
      ok: true,
      levels: { productId: HAMMER, minimumMilli: 1_500, reorderPointMilli: 2_000, maximumMilli: null },
    });
  });
});
