import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import type { ReceivingLine } from '../../shared/fast-receiving';
import type { SerialCheck } from '../../shared/traceability';
import { daysLeftText } from '../products/ExpiryNotice';
import { applyTypedTraces } from '../purchasing/ReceivingPanel';
import { readTypedTrace, splitSerials } from '../purchasing/trace-input';
import { describeSerialTrace } from '../repairs/RepairsDialog';
import { lotExpiryText } from './LotPickerDialog';
import { SaleControlsDialog, serialProblem } from './SaleControlsDialog';

afterEach(cleanup);

describe('readTypedTrace (F4-16, F4-17)', () => {
  it('leaves a plain product and an empty lot without anything to send, so receiving is never blocked', () => {
    expect(readTypedTrace(undefined, { lotCode: 'X', expiresOn: '', serials: '' }, 5000)).toEqual({ ok: true });
    expect(readTypedTrace('lot', { lotCode: ' ', expiresOn: '', serials: '' }, 5000)).toEqual({ ok: true });
  });

  it('puts the whole line in one lot, in capitals, with its expiry', () => {
    expect(readTypedTrace('lot', { lotCode: ' l-12 ', expiresOn: '2027-03-31', serials: '' }, 5000)).toEqual({
      ok: true,
      lots: [{ code: 'L-12', expiresOn: '2027-03-31', quantityMilli: 5000 }],
    });
  });

  it('asks for the lot of an expiry typed alone, and refuses a day that does not exist', () => {
    expect(readTypedTrace('lot', { lotCode: '', expiresOn: '2027-03-31', serials: '' }, 1000)).toMatchObject({ ok: false });
    expect(readTypedTrace('lot', { lotCode: 'A', expiresOn: '2027-02-30', serials: '' }, 1000)).toEqual({ ok: false, problem: 'Revisa la fecha de caducidad.' });
  });

  it('takes one serial per piece, scanned one per line or with commas', () => {
    expect(splitSerials('tp-1\nTP-2, tp-3\n\n')).toEqual(['TP-1', 'TP-2', 'TP-3']);
    expect(readTypedTrace('serial', { lotCode: '', expiresOn: '', serials: 'tp-1\ntp-2' }, 2000)).toEqual({ ok: true, serials: ['TP-1', 'TP-2'] });
  });

  it('refuses a repeated serial and a count that does not match the pieces', () => {
    expect(readTypedTrace('serial', { lotCode: '', expiresOn: '', serials: 'A\na' }, 2000)).toEqual({ ok: false, problem: 'La serie A está repetida.' });
    expect(readTypedTrace('serial', { lotCode: '', expiresOn: '', serials: 'A' }, 2000)).toEqual({ ok: false, problem: 'Llegaron 2 piezas y hay 1 números de serie.' });
  });
});

describe('applyTypedTraces (fast receiving)', () => {
  const line = (productId: string, tracking: ReceivingLine['tracking'], quantityMilli: number): ReceivingLine => ({
    productId,
    name: productId,
    unit: 'piece',
    barcode: null,
    supplierCode: null,
    taxRate: { factor: 'rate', rateBp: 1600 },
    listCostE6: null,
    previousCostE6: null,
    stockMilli: 0,
    unitPriceE4: 10_000,
    orderedMilli: 0,
    alreadyReceivedMilli: 0,
    quantityMilli,
    unitCostE6: 1_000_000,
    orderCostE6: null,
    ...(tracking === undefined ? {} : { tracking }),
  });

  it('puts the lot with the quantity that arrives now and leaves plain lines alone', () => {
    const result = applyTypedTraces([line('paint', 'lot', 3000), line('nails', undefined, 1000)], { paint: { lotCode: 'p1', expiresOn: '', serials: '' } });
    expect(result).toMatchObject({ ok: true, lines: [{ productId: 'paint', lots: [{ code: 'P1', expiresOn: null, quantityMilli: 3000 }] }, { productId: 'nails' }] });
    expect(result.ok && 'lots' in (result.lines[1] ?? {})).toBe(false);
  });

  it('names the product of the first line to fix', () => {
    expect(applyTypedTraces([line('drill', 'serial', 2000)], { drill: { lotCode: '', expiresOn: '', serials: 'A' } })).toEqual({ ok: false, problem: 'drill: Llegaron 2 piezas y hay 1 números de serie.' });
  });
});

describe('texts of controlled products', () => {
  it('says how far the expiry is', () => {
    expect(daysLeftText({ daysLeft: 5 })).toBe('caduca en 5 días');
    expect(daysLeftText({ daysLeft: 0 })).toBe('caduca hoy');
    expect(daysLeftText({ daysLeft: -1 })).toBe('caducó hace 1 día');
    expect(lotExpiryText({ expiresOn: '2026-01-01' }, '2026-06-01')).toBe('caducó el 2026-01-01');
    expect(lotExpiryText({ expiresOn: null }, '2026-06-01')).toBe('sin caducidad');
  });

  it('tells the repair counter where a serial was bought and sold', () => {
    expect(
      describeSerialTrace({
        serialNumber: 'TP-1',
        productId: 'p',
        productName: 'Taladro',
        inStock: false,
        events: [
          { kind: 'receipt', occurredAt: '2026-10-01T15:00:00.000Z', saleFolio: null, saleId: null },
          { kind: 'sale', occurredAt: '2026-11-02T18:00:00.000Z', saleFolio: 42, saleId: 's' },
        ],
      }),
    ).toBe('Serie de Taladro. Entró a la tienda el 2026-10-01. Se vendió el 2026-11-02 en la venta 42.');
  });

  it('refuses a serial already sold or of another product', () => {
    expect(serialProblem({ status: 'sold' }, 'A')).toBe('La serie A ya se vendió y no ha regresado.');
    expect(serialProblem({ status: 'other_product', productName: 'Pulidora' }, 'A')).toBe('La serie A es de Pulidora.');
    expect(serialProblem({ status: 'new' }, 'A')).toBeNull();
  });
});

describe('SaleControlsDialog (F4-17, F4-20)', () => {
  beforeAll(() => {
    // jsdom has no modal dialogs.
    HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
      this.setAttribute('open', '');
    };
  });
  const drill = { lineKey: 'drill', productId: 'drill', productName: 'Taladro', count: 2, serials: [] };

  it('scans the serials one after another, refuses one already sold, and confirms with Enter once complete', async () => {
    const checks: Record<string, SerialCheck> = { 'TP-1': { status: 'available' }, 'TP-2': { status: 'sold' }, 'TP-3': { status: 'new' } };
    const onConfirm = vi.fn();
    render(<SaleControlsDialog needsAge={false} serialLines={[drill]} checkSerial={(_productId, serial) => Promise.resolve(checks[serial] ?? { status: 'new' })} onConfirm={onConfirm} onCancel={() => undefined} />);
    const box = screen.getByRole('textbox', { name: 'Número de serie' });
    const scan = async (serial: string): Promise<void> => {
      fireEvent.change(box, { target: { value: serial } });
      await act(async () => {
        fireEvent.keyDown(window, { key: 'Enter' });
      });
    };
    await scan('tp-1');
    await scan('tp-2');
    expect(screen.getByRole('alert').textContent).toContain('TP-2 ya se vendió');
    await scan('tp-1');
    expect(screen.getByRole('alert').textContent).toContain('TP-1 ya está en esta venta');
    await scan('tp-3');
    await waitFor(() => expect(screen.queryByRole('textbox', { name: 'Número de serie' })).toBeNull());
    fireEvent.keyDown(window, { key: 'Enter' });
    expect(onConfirm).toHaveBeenCalledWith({ drill: ['TP-1', 'TP-3'] }, null);
  });

  it('asks only for the age of the buyer when the sale has no serials, and Esc goes back', () => {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    render(<SaleControlsDialog needsAge serialLines={[]} checkSerial={() => Promise.resolve({ status: 'new' })} onConfirm={onConfirm} onCancel={onCancel} />);
    expect(screen.getByRole('note').textContent).toContain('mayores de 18 años');
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onCancel).toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /Es mayor de edad/u }));
    expect(onConfirm).toHaveBeenCalledWith({}, null);
  });
});
