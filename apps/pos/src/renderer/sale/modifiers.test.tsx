import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import type { ModifierGroup } from '../../shared/composition';
import type { CatalogProduct } from '../../shared/pos-api';
import { ModifierPicker } from './ModifierPicker';
import { promoteSale } from './sale-promotions';
import { EMPTY_SALE, lineKeyOf, saleReducer, type SaleAction, type SaleState } from './sale-state';

afterEach(cleanup);

beforeAll(() => {
  // jsdom has no modal dialogs.
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.setAttribute('open', '');
  };
});

const WAFFLE_ID = '0194f000-0000-7000-8000-00000000c002';

const NUTELLA = { optionId: 'nutella', groupName: 'Toppings', optionName: 'Nutella', priceCents: 1_500 };
const CHAMOY = { optionId: 'chamoy', groupName: 'Toppings', optionName: 'Chamoy', priceCents: 0 };
const TOPPINGS: ModifierGroup = {
  id: 'toppings',
  name: 'Toppings',
  minSelections: 0,
  maxSelections: 2,
  options: [
    { id: 'nutella', name: 'Nutella', priceCents: 1_500, ingredients: [] },
    { id: 'chamoy', name: 'Chamoy', priceCents: 0, ingredients: [] },
  ],
};
const SIZE: ModifierGroup = {
  id: 'size',
  name: 'Tamaño',
  minSelections: 1,
  maxSelections: 1,
  options: [
    { id: 'small', name: 'Chico', priceCents: 0, ingredients: [] },
    { id: 'large', name: 'Grande', priceCents: 1_000, ingredients: [] },
  ],
};
const WAFFLE: CatalogProduct & { modifierGroups: readonly ModifierGroup[] } = {
  id: WAFFLE_ID,
  name: 'Waffle',
  unit: 'piece',
  unitPriceE4: 500_000,
  taxRate: { factor: 'rate', rateBp: 1600 },
  modifierGroups: [SIZE, TOPPINGS],
};

function apply(...actions: SaleAction[]): SaleState {
  return actions.reduce(saleReducer, EMPTY_SALE);
}

/** A key the cashier presses, well apart from the one before, so it is never read as a scanner burst. */
let clock = 0;
function press(key: string): void {
  clock += 1_000;
  const event = new KeyboardEvent('keydown', { key, bubbles: true });
  Object.defineProperty(event, 'timeStamp', { value: clock });
  act(() => {
    window.dispatchEvent(event);
  });
}

describe('a line with options on the screen (F4-14)', () => {
  it('charges the options on top of the product and keeps each choice as a line of its own', () => {
    const sale = apply(
      { type: 'add-product', product: WAFFLE, modifiers: [NUTELLA] },
      { type: 'add-product', product: WAFFLE, modifiers: [NUTELLA] },
      { type: 'add-product', product: WAFFLE, modifiers: [CHAMOY] },
      { type: 'add-product', product: WAFFLE },
    );

    expect(sale.lines.map((line) => [lineKeyOf(line), line.quantity.milli, line.totals.totalCents])).toEqual([
      [`${WAFFLE_ID}+nutella`, 2_000, 13_000],
      [`${WAFFLE_ID}+chamoy`, 1_000, 5_000],
      [WAFFLE_ID, 1_000, 5_000],
    ]);
    expect(sale.totals.totalCents).toBe(23_000);
  });

  it('keeps the options when the quantity changes', () => {
    const sale = apply({ type: 'add-product', product: WAFFLE, modifiers: [NUTELLA] }, { type: 'change-quantity', units: 1 });

    expect(sale.lines[0]!.modifiers).toEqual([NUTELLA]);
    expect(sale.lines[0]!.totals.totalCents).toBe(13_000);
  });

  it('lets the promotions discount the product but never the options', () => {
    const sale = apply({ type: 'add-product', product: WAFFLE, modifiers: [NUTELLA], quantityMilli: 3_000 });
    const rule = {
      id: '0194f000-0000-7000-8000-000000000301',
      revision: 1,
      definition: {
        schemaVersion: 2,
        name: '3x2 en waffles',
        active: true,
        priority: 10,
        stackable: false,
        validFrom: null,
        validUntil: null,
        target: { kind: 'products', productIds: [WAFFLE_ID] },
        condition: { minQuantityMilli: 0 },
        action: { type: 'buy_x_pay_y', buyQuantity: 3, payQuantity: 2 },
      },
    };

    const promoted = promoteSale(sale.lines, [rule], '2027-03-10T18:00:00.000Z');

    expect(promoted.totals.totalCents).toBe(14_500);
  });
});

describe('ModifierPicker (F4-14)', () => {
  it('toggles options with the digits, swaps the one of a single-choice group, and adds them with Enter', () => {
    const onConfirm = vi.fn();
    render(<ModifierPicker product={WAFFLE} onConfirm={onConfirm} onCancel={vi.fn()} />);

    expect(screen.getByRole('status').textContent).toContain('Falta elegir en Tamaño');
    press('Enter');
    expect(onConfirm).not.toHaveBeenCalled();

    press('1');
    press('2');
    press('3');
    press('4');
    press('4');
    expect(screen.getByRole('status').textContent).toBe('Extras: +$25.00 por pieza');
    press('Enter');

    expect(onConfirm).toHaveBeenCalledWith([
      { optionId: 'large', groupName: 'Tamaño', optionName: 'Grande', priceCents: 1_000 },
      { optionId: 'nutella', groupName: 'Toppings', optionName: 'Nutella', priceCents: 1_500 },
    ]);
  });

  it('adds nothing with Esc', () => {
    const onCancel = vi.fn();
    const onConfirm = vi.fn();
    render(<ModifierPicker product={WAFFLE} onConfirm={onConfirm} onCancel={onCancel} />);

    press('Escape');

    expect(onCancel).toHaveBeenCalled();
    expect(onConfirm).not.toHaveBeenCalled();
  });
});
