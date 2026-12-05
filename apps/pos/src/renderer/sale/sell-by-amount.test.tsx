import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { CatalogProduct } from '../../shared/pos-api';
import { rememberedEntryMode, rememberEntryMode, type EntryModeStorage } from './entry-mode-memory';
import { QuantityDialog } from './QuantityDialog';
import { readAmount, smallestAmountCents } from './quantity-entry';

function product(unit: CatalogProduct['unit'], unitPriceE4: number, id = 'p'): CatalogProduct {
  return { id, name: 'Estopa', unit, unitPriceE4, taxRate: { factor: 'rate', rateBp: 1600 } };
}

const OAKUM = product('kilogram', 480_000, 'oakum');
const CABLE = product('meter', 125_000, 'cable');

/** A storage in memory, like the window's local storage. */
function memoryStorage(): EntryModeStorage & { readonly items: Map<string, string> } {
  const items = new Map<string, string>();
  return { items, getItem: (key) => items.get(key) ?? null, setItem: (key, value) => void items.set(key, value) };
}

describe('readAmount (E1-64)', () => {
  it("turns the owner's $10 of oakum at $48.00/kg into 0.208 kg, charged $9.98", () => {
    expect(readAmount('10', OAKUM)).toEqual({
      status: 'ok',
      quantity: { milli: 208, unit: 'kilogram' },
      amountCents: 998,
      needsConfirmation: false,
      requestedCents: 1000,
    });
  });

  it('sells meters by amount: $50 of cable at $12.50/m is exactly 4 m', () => {
    expect(readAmount('50', CABLE)).toMatchObject({ status: 'ok', quantity: { milli: 4000 }, amountCents: 5000 });
  });

  it('uses the price the line is charged at, such as a special price', () => {
    expect(readAmount('10', { ...OAKUM, unitPriceE4: 420_000 })).toMatchObject({ quantity: { milli: 238 }, amountCents: 1000 });
  });

  it('never charges more than the amount asked for', () => {
    for (let cents = 1; cents <= 5000; cents += 7) {
      const reading = readAmount((cents / 100).toFixed(2), OAKUM);
      if (reading.status === 'ok') {
        expect(reading.amountCents).toBeLessThanOrEqual(cents);
      }
    }
  });

  it('asks for confirmation when the amount buys more than a shop sells at once', () => {
    expect(readAmount('3000', OAKUM)).toMatchObject({ status: 'ok', needsConfirmation: true });
  });

  it('waits while nothing is typed', () => {
    expect(readAmount(' ', OAKUM)).toEqual({ status: 'empty' });
  });

  it.each([
    ['0', 'mayor que cero'],
    ['10.555', '2 decimales'],
    ['abc', 'con números'],
  ])('refuses %j with a message', (text, message) => {
    expect(readAmount(text, OAKUM)).toMatchObject({ status: 'invalid', message: expect.stringContaining(message) });
  });

  it('says what the smallest amount is when the amount does not reach 0.001 of the unit', () => {
    const saffron = product('kilogram', 10_000_000);

    expect(smallestAmountCents(saffron)).toBe(100);
    expect(readAmount('0.50', saffron)).toEqual({ status: 'invalid', message: 'No alcanza para 0.001 kg. El mínimo es $1.00.' });
  });

  it('asks for the quantity when the product has no price', () => {
    expect(readAmount('10', product('kilogram', 0))).toMatchObject({ status: 'invalid', message: expect.stringContaining('no tiene precio') });
  });
});

describe('the entry mode a product remembers', () => {
  it('opens by quantity until a product is sold by amount, and by amount after that', () => {
    const storage = memoryStorage();
    expect(rememberedEntryMode('oakum', storage)).toBe('quantity');

    rememberEntryMode('oakum', 'amount', storage);
    expect(rememberedEntryMode('oakum', storage)).toBe('amount');
    expect(rememberedEntryMode('cable', storage)).toBe('quantity');

    rememberEntryMode('oakum', 'quantity', storage);
    expect(rememberedEntryMode('oakum', storage)).toBe('quantity');
  });

  it('opens by quantity when what is stored is damaged', () => {
    const storage = memoryStorage();
    storage.items.set('pos.amount-entry-products', '{not json');

    expect(rememberedEntryMode('oakum', storage)).toBe('quantity');
  });

  it('keeps selling when the storage cannot save', () => {
    const storage: EntryModeStorage = {
      getItem: () => null,
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
    };

    expect(() => rememberEntryMode('oakum', 'amount', storage)).not.toThrow();
  });
});

describe('QuantityDialog by amount', () => {
  beforeAll(() => {
    // jsdom has no modal dialogs.
    HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
      this.setAttribute('open', '');
    };
  });

  beforeEach(() => window.localStorage.clear());
  afterEach(cleanup);

  it('switches to the amount with F3, shows the quantity and what is charged, and adds the quantity', () => {
    const onConfirm = vi.fn();
    render(<QuantityDialog product={OAKUM} onConfirm={onConfirm} onCancel={vi.fn()} />);
    expect(screen.getByRole('textbox', { name: 'Cantidad' })).toBeTruthy();

    fireEvent.keyDown(window, { key: 'F3' });
    fireEvent.change(screen.getByRole('textbox', { name: 'Importe' }), { target: { value: '10' } });

    expect(screen.getByRole('status', { name: 'Cantidad que alcanza' }).textContent).toBe('0.208 kg');
    expect(screen.getByRole('status', { name: 'Importe de la línea' }).textContent).toBe('$9.98');
    expect(screen.getByRole('note').textContent).toContain('Se cobra $9.98 de los $10.00');
    fireEvent.keyDown(window, { key: 'Enter' });

    expect(onConfirm).toHaveBeenCalledWith(208);
  });

  it('opens by amount the next time the same product is measured', () => {
    const first = render(<QuantityDialog product={OAKUM} onConfirm={vi.fn()} onCancel={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Importe $' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Importe' }), { target: { value: '20' } });
    fireEvent.keyDown(window, { key: 'Enter' });
    first.unmount();

    render(<QuantityDialog product={OAKUM} onConfirm={vi.fn()} onCancel={vi.fn()} />);

    expect(screen.getByRole('textbox', { name: 'Importe' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Importe $' }).getAttribute('aria-pressed')).toBe('true');
  });

  it('starts the box over when the mode changes, so a quantity is never read as pesos', () => {
    render(<QuantityDialog product={OAKUM} onConfirm={vi.fn()} onCancel={vi.fn()} />);
    fireEvent.change(screen.getByRole('textbox', { name: 'Cantidad' }), { target: { value: '2' } });

    fireEvent.keyDown(window, { key: 'F3' });

    expect((screen.getByRole('textbox', { name: 'Importe' }) as HTMLInputElement).value).toBe('');
  });
});
