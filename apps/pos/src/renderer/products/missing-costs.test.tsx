import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import type { MissingCostProduct } from '../../shared/missing-costs';
import type { ProductPanelDetail, UpdateProductRequest, UpdateProductResult } from '../../shared/product-admin';
import { costBoxesOf, readCostBoxes, typeCostWithoutVat, typeCostWithVat } from './missing-cost-form';
import { MissingCostsDialog, type MissingCostsProductApi } from './MissingCostsDialog';

const SIXTEEN = { factor: 'rate', rateBp: 1600 } as const;
const EXEMPT = { factor: 'exempt', rateBp: 0 } as const;

const TAPE_ID = '019a5f2e-7c40-7b1a-9d2e-3f4a5b6c7d90';
const CABLE_ID = '019a5f2e-7c40-7b1a-9d2e-3f4a5b6c7d91';
const SEED_ID = '019a5f2e-7c40-7b1a-9d2e-3f4a5b6c7d92';

function missing(productId: string, name: string, overrides: Partial<MissingCostProduct> = {}): MissingCostProduct {
  return { productId, name, unit: 'piece', taxRate: SIXTEEN, stockMilli: 4_000, recentSaleCount: 2, suggestion: null, ...overrides };
}

function detailOf(product: MissingCostProduct, overrides: Partial<ProductPanelDetail> = {}): ProductPanelDetail {
  return {
    id: product.productId,
    name: product.name,
    unit: product.unit,
    unitPriceE4: 250_000,
    taxRate: product.taxRate,
    unitCostE6: null,
    effectiveCostE6: null,
    isActive: true,
    revision: 3,
    barcodes: ['7501234567890'],
    releasedCodes: [],
    stockMilli: product.stockMilli,
    movementCount: 2,
    recentMovements: [],
    ...overrides,
  };
}

const TAPE = missing(TAPE_ID, 'Cinta de aislar negra', { suggestion: { supplierName: 'Ferretera del Centro', supplierCode: 'CA-34', costE6: 8_550_000, listDate: '2026-12-01' } });
const CABLE = missing(CABLE_ID, 'Cable THW calibre 12', { unit: 'meter', stockMilli: 12_500 });
const SEED = missing(SEED_ID, 'Semilla de pasto', { taxRate: EXEMPT, stockMilli: 0, recentSaleCount: 0 });

beforeAll(() => {
  // jsdom has no modal dialogs.
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.setAttribute('open', '');
  };
});

afterEach(cleanup);

function apiWith(list: readonly MissingCostProduct[], update: (request: UpdateProductRequest) => UpdateProductResult = (request) => ({ status: 'updated', product: detailOf(list.find((product) => product.productId === request.productId)!, { unitCostE6: request.unitCostE6, effectiveCostE6: request.unitCostE6, revision: 4 }) })): MissingCostsProductApi & { updateProduct: ReturnType<typeof vi.fn> } {
  return {
    listMissingCosts: vi.fn(() => Promise.resolve(list)),
    getProductDetail: vi.fn((productId: string) => Promise.resolve(detailOf(list.find((product) => product.productId === productId)!))),
    updateProduct: vi.fn((request: UpdateProductRequest) => Promise.resolve(update(request))),
  };
}

const press = (key: string): boolean => fireEvent.keyDown(window, { key });

describe('the two boxes of the cost (E1-76)', () => {
  it('works out the cost without VAT from the one with VAT, and the other way around', () => {
    expect(typeCostWithVat('116', SIXTEEN)).toEqual({ withVat: '116', withoutVat: '100.00', typed: 'withVat' });
    expect(typeCostWithoutVat('100', SIXTEEN)).toEqual({ withVat: '116.00', withoutVat: '100', typed: 'withoutVat' });
    expect(typeCostWithVat('20', EXEMPT)).toEqual({ withVat: '20', withoutVat: '20.00', typed: 'withVat' });
    expect(typeCostWithVat('12.3.4', SIXTEEN).withoutVat).toBe('');
  });

  it('reads the box typed last, and keeps the cost before VAT in millionths of a peso', () => {
    expect(readCostBoxes(typeCostWithVat('116', SIXTEEN), SIXTEEN)).toEqual({ ok: true, unitCostE6: 100_000_000 });
    expect(readCostBoxes(typeCostWithVat('10', SIXTEEN), SIXTEEN)).toEqual({ ok: true, unitCostE6: 8_620_690 });
    expect(readCostBoxes(typeCostWithoutVat('8.620690', SIXTEEN), SIXTEEN)).toEqual({ ok: true, unitCostE6: 8_620_690 });
    expect(readCostBoxes(costBoxesOf(8_550_000, SIXTEEN), SIXTEEN)).toEqual({ ok: true, unitCostE6: 8_550_000 });
    expect(readCostBoxes(typeCostWithVat('', SIXTEEN), SIXTEEN)).toEqual({ ok: false, message: 'Escribe el costo con IVA o sin IVA, o salta este producto.' });
  });
});

describe('the walk-through of the products without cost (E1-76)', () => {
  it('lists the products in order and starts the walk-through from any of them', async () => {
    render(<MissingCostsDialog productApi={apiWith([TAPE, CABLE, SEED])} isOwner onClose={vi.fn()} />);

    const table = await screen.findByRole('table', { name: 'Productos sin costo' });
    expect(within(table).getAllByRole('rowheader').map((cell) => cell.textContent)).toEqual(['Cinta de aislar negra', 'Cable THW calibre 12', 'Semilla de pasto']);
    expect(within(table).getByText('$9.918 c/IVA · $8.55 s/IVA (Ferretera del Centro)')).toBeDefined();

    fireEvent.click(screen.getByRole('button', { name: 'Colocar costo a Cable THW calibre 12' }));

    expect(await screen.findByRole('heading', { name: 'Cable THW calibre 12' })).toBeDefined();
    expect(screen.getByRole('status', { name: 'Avance' }).textContent).toBe('1 de 3');
    expect(screen.getByText(/Existencia:/).textContent).toContain('12.500');
  });

  it('saves with Enter through the request of the product panel, and moves on to the next one', async () => {
    const api = apiWith([TAPE, CABLE]);
    render(<MissingCostsDialog productApi={api} isOwner startWalking onClose={vi.fn()} />);
    await screen.findByRole('heading', { name: 'Cinta de aislar negra' });

    fireEvent.change(screen.getByRole('textbox', { name: 'Costo c/IVA' }), { target: { value: '11.60' } });
    expect((screen.getByRole('textbox', { name: 'Costo s/IVA' }) as HTMLInputElement).value).toBe('10.00');
    press('Enter');

    expect(await screen.findByRole('heading', { name: 'Cable THW calibre 12' })).toBeDefined();
    expect(screen.getByRole('status', { name: 'Avance' }).textContent).toBe('2 de 2');
    expect(api.updateProduct).toHaveBeenCalledWith({
      productId: TAPE_ID,
      expectedRevision: 3,
      name: 'Cinta de aislar negra',
      unit: 'piece',
      taxRate: SIXTEEN,
      unitCostE6: 10_000_000,
      isActive: true,
      barcodes: ['7501234567890'],
    });
    expect(screen.getByRole('note').textContent).toBe('Guardé el costo de «Cinta de aislar negra»: $10.00 sin IVA.');
    expect((screen.getByRole('textbox', { name: 'Costo c/IVA' }) as HTMLInputElement).value).toBe('');
  });

  it('takes the cost of the supplier price list as a suggestion with F4', async () => {
    const api = apiWith([TAPE]);
    render(<MissingCostsDialog productApi={api} isOwner startWalking onClose={vi.fn()} />);
    await screen.findByRole('heading', { name: 'Cinta de aislar negra' });

    expect(screen.getByText(/Lista del proveedor:/).textContent).toContain('$8.55 s/IVA (Ferretera del Centro)');
    press('F4');
    expect((screen.getByRole('textbox', { name: 'Costo s/IVA' }) as HTMLInputElement).value).toBe('8.55');
    expect((screen.getByRole('textbox', { name: 'Costo c/IVA' }) as HTMLInputElement).value).toBe('9.918');
    press('Enter');

    await screen.findByRole('region', { name: 'Fin del recorrido' });
    expect(api.updateProduct).toHaveBeenCalledWith(expect.objectContaining({ unitCostE6: 8_550_000 }));
    expect(screen.getByRole('status').textContent).toContain('guardaste 1 costo(s) y saltaste 0');
  });

  it('skips a product with F3, passes over one that got a cost meanwhile, and closes with Esc keeping the rest', async () => {
    const api = apiWith([TAPE, CABLE, SEED]);
    api.getProductDetail = vi.fn((productId: string) =>
      Promise.resolve(productId === CABLE_ID ? detailOf(CABLE, { unitCostE6: 5_000_000, effectiveCostE6: 5_000_000 }) : detailOf(productId === TAPE_ID ? TAPE : SEED)),
    );
    const onClose = vi.fn();
    render(<MissingCostsDialog productApi={api} isOwner startWalking onClose={onClose} />);
    await screen.findByRole('heading', { name: 'Cinta de aislar negra' });

    press('F3');

    expect(await screen.findByRole('heading', { name: 'Semilla de pasto' })).toBeDefined();
    expect(screen.getByRole('status', { name: 'Avance' }).textContent).toBe('3 de 3');
    expect(screen.getByRole('note').textContent).toBe('Saltaste «Cinta de aislar negra»: sigue en la lista para después.');
    press('Escape');

    expect(onClose).toHaveBeenCalledWith(0);
    expect(api.updateProduct).not.toHaveBeenCalled();
  });

  it('goes back to the list read again with «Terminar luego» when it was opened from the menu', async () => {
    const api = apiWith([TAPE, CABLE]);
    render(<MissingCostsDialog productApi={api} isOwner onClose={vi.fn()} />);
    await screen.findByRole('table', { name: 'Productos sin costo' });
    press('Enter');
    await screen.findByRole('heading', { name: 'Cinta de aislar negra' });

    fireEvent.click(screen.getByRole('button', { name: /Terminar luego/ }));

    expect(await screen.findByRole('table', { name: 'Productos sin costo' })).toBeDefined();
    expect(api.listMissingCosts).toHaveBeenCalledTimes(2);
  });

  it('asks a cashier for the PIN of the owner, and clears it when it is wrong', async () => {
    const api = apiWith([TAPE], () => ({ status: 'wrong_pin', attemptsLeft: 2 }));
    render(<MissingCostsDialog productApi={api} isOwner={false} startWalking onClose={vi.fn()} />);
    await screen.findByRole('heading', { name: 'Cinta de aislar negra' });
    fireEvent.change(screen.getByRole('textbox', { name: 'Costo s/IVA' }), { target: { value: '8' } });

    press('Enter');
    expect(screen.getByRole('alert').textContent).toBe('Pídele al dueño que escriba su PIN.');
    expect(api.updateProduct).not.toHaveBeenCalled();

    const pin = screen.getByLabelText('PIN del dueño');
    fireEvent.change(pin, { target: { value: '1111' } });
    press('Enter');

    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('PIN del dueño incorrecto. Quedan 2 intentos. Quedó anotado en la bitácora.'));
    expect(api.updateProduct).toHaveBeenCalledWith(expect.objectContaining({ unitCostE6: 8_000_000, ownerPin: '1111' }));
    expect((pin as HTMLInputElement).value).toBe('');
    expect(screen.getByRole('heading', { name: 'Cinta de aislar negra' })).toBeDefined();
  });

  it('says so when no product is missing a cost', async () => {
    render(<MissingCostsDialog productApi={apiWith([])} isOwner onClose={vi.fn()} />);

    expect((await screen.findByRole('status')).textContent).toContain('Todos tus productos activos tienen costo.');
    expect(screen.queryByRole('button', { name: /Empezar/ })).toBeNull();
  });
});

describe('giving up a product from the review of the costs (E1-76, ADR 0159)', () => {
  it('gives up the product of the walk-through with the request of F10, and shows the next one in its place', async () => {
    const api = apiWith([TAPE, CABLE], () => ({ status: 'updated', product: detailOf(TAPE, { isActive: false, barcodes: [], revision: 4 }) }));
    const onClose = vi.fn();
    render(<MissingCostsDialog productApi={api} isOwner startWalking onClose={onClose} />);
    await screen.findByRole('heading', { name: 'Cinta de aislar negra' });

    fireEvent.click(screen.getByRole('button', { name: 'Eliminar' }));

    const question = screen.getByRole('dialog', { name: '¿Eliminar Cinta de aislar negra?' });
    expect(question.textContent).toContain('sus códigos quedan libres para otro producto');
    expect(question.textContent).toContain('«Dados de baja»');
    expect(within(question).getByRole('note').textContent).toContain('Todavía tiene 4 pza en existencia');
    press('Enter');

    expect(await screen.findByRole('heading', { name: 'Cable THW calibre 12' })).toBeDefined();
    expect(api.updateProduct).toHaveBeenCalledTimes(1);
    expect(api.updateProduct).toHaveBeenCalledWith({
      productId: TAPE_ID,
      expectedRevision: 3,
      name: 'Cinta de aislar negra',
      unit: 'piece',
      taxRate: SIXTEEN,
      unitCostE6: null,
      isActive: false,
      barcodes: ['7501234567890'],
    });
    expect(screen.queryByRole('dialog', { name: /Eliminar/ })).toBeNull();
    expect(screen.getByRole('status', { name: 'Avance' }).textContent).toBe('1 de 1');
    expect(screen.getByRole('note').textContent).toContain('Eliminaste «Cinta de aislar negra»');
    press('Escape');

    expect(onClose).toHaveBeenCalledWith(1);
  });

  it('gives up a product from the list, and Esc on the question writes nothing', async () => {
    const api = apiWith([TAPE, CABLE, SEED], () => ({ status: 'updated', product: detailOf(SEED, { isActive: false, revision: 4 }) }));
    render(<MissingCostsDialog productApi={api} isOwner onClose={vi.fn()} />);
    await screen.findByRole('table', { name: 'Productos sin costo' });

    fireEvent.click(screen.getByRole('button', { name: 'Eliminar Semilla de pasto' }));
    const question = await screen.findByRole('dialog', { name: '¿Eliminar Semilla de pasto?' });
    expect(within(question).queryByRole('note')).toBeNull();
    press('Escape');
    expect(screen.queryByRole('dialog', { name: /Eliminar/ })).toBeNull();
    expect(screen.getByRole('table', { name: 'Productos sin costo' })).toBeDefined();
    expect(api.updateProduct).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Eliminar Semilla de pasto' }));
    fireEvent.click(await screen.findByRole('button', { name: /Sí, eliminar/ }));

    await waitFor(() => expect(screen.queryByRole('rowheader', { name: 'Semilla de pasto' })).toBeNull());
    const table = screen.getByRole('table', { name: 'Productos sin costo' });
    expect(within(table).getAllByRole('rowheader').map((cell) => cell.textContent)).toEqual(['Cinta de aislar negra', 'Cable THW calibre 12']);
    expect(api.updateProduct).toHaveBeenCalledWith(expect.objectContaining({ productId: SEED_ID, isActive: false }));
  });

  it('asks a cashier for the PIN of the owner inside the question, and keeps the question open when it is wrong', async () => {
    const api = apiWith([TAPE], () => ({ status: 'wrong_pin', attemptsLeft: 2 }));
    render(<MissingCostsDialog productApi={api} isOwner={false} startWalking onClose={vi.fn()} />);
    await screen.findByRole('heading', { name: 'Cinta de aislar negra' });
    fireEvent.click(screen.getByRole('button', { name: 'Eliminar' }));
    const question = screen.getByRole('dialog', { name: '¿Eliminar Cinta de aislar negra?' });

    press('Enter');
    expect(within(question).getByRole('alert').textContent).toBe('Pídele al dueño que escriba su PIN.');
    expect(api.updateProduct).not.toHaveBeenCalled();

    const pin = within(question).getByLabelText('PIN del dueño para eliminar');
    fireEvent.change(pin, { target: { value: '1111' } });
    press('Enter');

    await waitFor(() => expect(within(question).getByRole('alert').textContent).toBe('PIN del dueño incorrecto. Quedan 2 intentos. Quedó anotado en la bitácora.'));
    expect(api.updateProduct).toHaveBeenCalledWith(expect.objectContaining({ isActive: false, ownerPin: '1111' }));
    expect((pin as HTMLInputElement).value).toBe('');
    expect(screen.getByRole('heading', { name: 'Cinta de aislar negra' })).toBeDefined();
  });

  it('loads the product again and asks once more when it changed meanwhile', async () => {
    const api = apiWith([TAPE], () => ({ status: 'stale', product: detailOf(TAPE, { name: 'Cinta de aislar negra 19 mm', revision: 5 }) }));
    render(<MissingCostsDialog productApi={api} isOwner startWalking onClose={vi.fn()} />);
    await screen.findByRole('heading', { name: 'Cinta de aislar negra' });
    fireEvent.click(screen.getByRole('button', { name: 'Eliminar' }));
    press('Enter');

    const question = await screen.findByRole('dialog', { name: '¿Eliminar Cinta de aislar negra 19 mm?' });
    expect(within(question).getByRole('alert').textContent).toContain('no se eliminó');
    expect(screen.getByRole('heading', { name: 'Cinta de aislar negra 19 mm' })).toBeDefined();
  });
});
