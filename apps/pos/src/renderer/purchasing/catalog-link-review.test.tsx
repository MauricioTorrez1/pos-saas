import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import type { ApplyLinksResult, CatalogLinkReviewApi, LinkCandidate } from '../../shared/catalog-link-review';
import type { CatalogItem } from '../../shared/supplier-catalog';
import { CatalogLinkReview } from './CatalogLinkReview';
import { LinkReviewOffer } from './LinkReviewOffer';

const SIXTEEN = { factor: 'rate', rateBp: 1600 } as const;
const ITEM: CatalogItem = {
  id: '019a5f2e-7c40-7b1a-9d2e-3f4a5b6c7d01',
  supplierId: '019a5f2e-7c40-7b1a-9d2e-3f4a5b6c7d02',
  supplierName: 'Ferretera del Centro',
  supplierCode: 'PZ-200',
  description: 'PINZA ELECTRICISTA 8 PULG',
  purchaseUnit: null,
  piecesPerUnitMilli: 1000,
  listCostE6: 200_000_000,
  baseUnitCostE6: 200_000_000,
  baseUnitCostWithVatE6: 232_000_000,
  costsIncludeVat: false,
  taxRate: SIXTEEN,
  productUnitPriceE4: null,
  productCostE6: null,
  productId: null,
  productName: null,
  productUnit: null,
  productBarcode: null,
  linkOrigin: null,
  listDate: '2026-12-01',
  source: 'file',
  barcode: '7501112223334',
};
const PLIERS: LinkCandidate = {
  productId: '019a5f2e-7c40-7b1a-9d2e-3f4a5b6c7d10',
  productName: 'Pinza Truper',
  unit: 'piece',
  taxRate: SIXTEEN,
  currentCostE6: 180_000_000,
  matchedCodes: ['7501112223334'],
  linkedSuppliers: [],
  items: [ITEM],
};
const THINNER: LinkCandidate = {
  productId: '019a5f2e-7c40-7b1a-9d2e-3f4a5b6c7d11',
  productName: 'Thinner estándar',
  unit: 'liter',
  taxRate: SIXTEEN,
  currentCostE6: 21_000_000,
  matchedCodes: ['7501000123456'],
  linkedSuppliers: [],
  items: [
    { ...ITEM, id: '019a5f2e-7c40-7b1a-9d2e-3f4a5b6c7d21', supplierName: 'Distribuidora Eléctrica', supplierCode: 'TH-1', description: 'THINNER STD 1 L', baseUnitCostE6: 20_000_000 },
    { ...ITEM, id: '019a5f2e-7c40-7b1a-9d2e-3f4a5b6c7d22', supplierCode: '7501000123456', description: 'THINNER ESTANDAR LITRO', baseUnitCostE6: 19_500_000 },
  ],
};
const HAMMER: LinkCandidate = {
  productId: '019a5f2e-7c40-7b1a-9d2e-3f4a5b6c7d12',
  productName: 'Martillo',
  unit: 'piece',
  taxRate: SIXTEEN,
  currentCostE6: 90_000_000,
  matchedCodes: ['MR-16'],
  linkedSuppliers: ['Ferretera del Centro'],
  items: [{ ...ITEM, id: '019a5f2e-7c40-7b1a-9d2e-3f4a5b6c7d23', supplierName: 'Eléctrica del Norte', supplierCode: 'MR-16', description: 'MARTILLO 16 OZ', baseUnitCostE6: 95_000_000 }],
};
const APPLIED: ApplyLinksResult = { status: 'applied', linkedCount: 2, costChangedCount: 1, goneCount: 0 };

beforeAll(() => {
  // jsdom has no modal dialogs.
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.setAttribute('open', '');
  };
});

afterEach(cleanup);

function apiWith(candidates: readonly LinkCandidate[], overrides: Partial<CatalogLinkReviewApi> = {}): CatalogLinkReviewApi {
  return {
    listLinkCandidates: vi.fn(() => Promise.resolve([...candidates])),
    applyLinks: vi.fn(() => Promise.resolve(APPLIED)),
    dismissLinkCandidates: vi.fn(() => Promise.resolve()),
    linkReviewNotice: vi.fn(() => Promise.resolve({ candidateCount: candidates.length })),
    markLinkReviewOffered: vi.fn(() => Promise.resolve()),
    ...overrides,
  };
}

function rowOf(name: string): HTMLElement {
  return screen.getByRole('row', { name, hidden: true });
}

describe('the review of the products to link (E1-79)', () => {
  it('shows each product with its cost today against the cost of the list, both with VAT, and the difference', async () => {
    render(<CatalogLinkReview api={apiWith([PLIERS])} titleId="review" onBack={vi.fn()} />);

    const row = await screen.findByRole('row', { name: 'Pinza Truper' });
    expect(row.textContent).toContain('Código 7501112223334 · por pza');
    expect(row.textContent).toContain('$208.80');
    expect(row.textContent).toContain('«PINZA ELECTRICISTA 8 PULG» · Ferretera del Centro (código PZ-200, lista del 01/12/2026)');
    expect(row.textContent).toContain('$232.00');
    expect(row.textContent).toContain('+$23.20 (+11.1 %)');
    expect(within(row).getByRole<HTMLInputElement>('checkbox', { name: 'Usar el costo de la lista' }).checked).toBe(true);
    expect(screen.getByLabelText('Resumen de la revisión').textContent).toBe('1 listo para vincular');
  });

  it('links every product with one list after a confirmation that says how many costs change, and leaves the ones to choose', async () => {
    const api = apiWith([PLIERS, THINNER, HAMMER]);
    render(<CatalogLinkReview api={api} titleId="review" onBack={vi.fn()} />);
    await screen.findByRole('row', { name: 'Pinza Truper' });

    expect(screen.getByLabelText('Resumen de la revisión').textContent).toBe('2 listos para vincular · 1 con varias listas: elige una');
    expect(within(rowOf('Martillo')).getByRole<HTMLInputElement>('checkbox', { name: 'Usar el costo de la lista' }).checked).toBe(false);
    expect(rowOf('Martillo').textContent).toContain('ya tiene proveedor: Ferretera del Centro');
    expect(rowOf('Thinner estándar').textContent).toContain('Elige una lista');
    fireEvent.keyDown(document.body, { key: 'F2' });

    const confirm = await screen.findByRole('dialog', { name: '¿Vincular 2 productos?' });
    expect(confirm.textContent).toContain('A 1 se le pone el costo de la lista');
    expect(confirm.textContent).toContain('1 con varias listas se quedan aquí hasta que elijas una.');
    fireEvent.click(within(confirm).getByRole('button', { name: /Sí, vincular/ }));

    await waitFor(() =>
      expect(api.applyLinks).toHaveBeenCalledExactlyOnceWith({
        decisions: [
          { productId: PLIERS.productId, itemId: ITEM.id, takeCost: true },
          { productId: HAMMER.productId, itemId: HAMMER.items[0]!.id, takeCost: false },
        ],
      }),
    );
    expect(await screen.findByText(/Listo: 2 productos vinculados, cambió el costo de 1\./)).toBeDefined();
    expect(api.listLinkCandidates).toHaveBeenCalledTimes(2);
  });

  it('links a product whose code is in several lists once the owner chooses one', async () => {
    const api = apiWith([THINNER]);
    render(<CatalogLinkReview api={api} titleId="review" onBack={vi.fn()} />);
    await screen.findByRole('row', { name: 'Thinner estándar' });
    expect(screen.queryByRole('button', { name: /Vincular todos/ })).toBeNull();
    expect(within(rowOf('Thinner estándar')).getByRole<HTMLButtonElement>('button', { name: 'Vincular' }).disabled).toBe(true);

    fireEvent.click(within(rowOf('Thinner estándar')).getByRole('radio', { name: /THINNER ESTANDAR LITRO/ }));
    expect(rowOf('Thinner estándar').textContent).toContain('−$1.74 (−7.1 %)');
    fireEvent.click(within(rowOf('Thinner estándar')).getByRole('button', { name: 'Vincular' }));

    await waitFor(() => expect(api.applyLinks).toHaveBeenCalledWith({ decisions: [{ productId: THINNER.productId, itemId: THINNER.items[1]!.id, takeCost: true }] }));
  });

  it('keeps the cost when the owner unchecks the box, and remembers «No vincular»', async () => {
    const api = apiWith([PLIERS, HAMMER]);
    render(<CatalogLinkReview api={api} titleId="review" onBack={vi.fn()} />);
    await screen.findByRole('row', { name: 'Pinza Truper' });

    fireEvent.click(within(rowOf('Pinza Truper')).getByRole('checkbox', { name: 'Usar el costo de la lista' }));
    fireEvent.click(within(rowOf('Pinza Truper')).getByRole('button', { name: 'Vincular' }));
    await waitFor(() => expect(api.applyLinks).toHaveBeenCalledWith({ decisions: [{ productId: PLIERS.productId, itemId: ITEM.id, takeCost: false }] }));

    fireEvent.click(within(rowOf('Martillo')).getByRole('button', { name: 'No vincular' }));
    await waitFor(() => expect(api.dismissLinkCandidates).toHaveBeenCalledWith({ productId: HAMMER.productId, itemIds: [HAMMER.items[0]!.id] }));
    expect(await screen.findByText('«Martillo» se queda sin vincular con esa lista y no se vuelve a proponer.')).toBeDefined();
  });

  it('says when there is nothing to link, and Esc goes back', async () => {
    const onBack = vi.fn();
    render(<CatalogLinkReview api={apiWith([])} titleId="review" onBack={onBack} />);
    expect(await screen.findByText(/No hay productos por vincular/)).toBeDefined();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(onBack).toHaveBeenCalledOnce();
  });
});

describe('the notice after the upgrade (E1-79)', () => {
  it('offers the review once with how many products wait; «Ahora no» remembers it was offered', async () => {
    const api = apiWith([PLIERS, HAMMER]);
    render(<LinkReviewOffer api={api} onOpenChange={vi.fn()} />);

    const notice = await screen.findByRole('status', { name: 'Productos sin vincular' });
    expect(notice.textContent).toContain('2 productos de tu catálogo tienen el código de una lista de proveedor y no están vinculados.');
    fireEvent.click(within(notice).getByRole('button', { name: /Ahora no/ }));

    expect(api.markLinkReviewOffered).toHaveBeenCalledOnce();
    expect(screen.queryByRole('status', { name: 'Productos sin vincular' })).toBeNull();
  });

  it('opens the review with «Revisar», which takes the keyboard until it closes', async () => {
    const api = apiWith([PLIERS]);
    const onOpenChange = vi.fn();
    render(<LinkReviewOffer api={api} onOpenChange={onOpenChange} />);

    fireEvent.click(within(await screen.findByRole('status', { name: 'Productos sin vincular' })).getByRole('button', { name: /Revisar/ }));

    expect(await screen.findByRole('heading', { name: 'Vincular productos con las listas', hidden: true })).toBeDefined();
    expect(api.markLinkReviewOffered).toHaveBeenCalledOnce();
    expect(onOpenChange).toHaveBeenLastCalledWith(true);
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(onOpenChange).toHaveBeenLastCalledWith(false);
  });

  it('shows nothing when nothing waits or the count cannot be read', async () => {
    const api = apiWith([], { linkReviewNotice: vi.fn(() => Promise.reject(new Error('closed'))) });
    render(<LinkReviewOffer api={api} onOpenChange={vi.fn()} />);
    await waitFor(() => expect(api.linkReviewNotice).toHaveBeenCalled());
    expect(screen.queryByRole('status', { name: 'Productos sin vincular' })).toBeNull();
  });
});
