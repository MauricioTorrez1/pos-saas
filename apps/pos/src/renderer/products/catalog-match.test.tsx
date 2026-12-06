import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import type { PosApi } from '../../shared/pos-api';
import type { CreateProductResult, NewProductRequest, ProductAdminApi, ProductDetail } from '../../shared/product-admin';
import type { CatalogItem } from '../../shared/supplier-catalog';
import { catalogCostWithVatText, formPatchForCatalogItem, listDateText } from './catalog-match';
import { NewProductDialog } from './NewProductDialog';
import { EMPTY_PRODUCT_FORM } from './product-form';

const SIXTEEN = { factor: 'rate', rateBp: 1600 } as const;
const PLIERS: CatalogItem = {
  id: '019a5f2e-7c40-7b1a-9d2e-3f4a5b6c7d01',
  supplierId: '019a5f2e-7c40-7b1a-9d2e-3f4a5b6c7d02',
  supplierName: 'Ferretera del Centro',
  supplierCode: 'PZ-200',
  description: 'Pinza de electricista 8 pulg',
  purchaseUnit: null,
  piecesPerUnitMilli: 1000,
  listCostE6: 200_000_000,
  baseUnitCostE6: 200_000_000,
  productId: null,
  productName: null,
  productUnit: null,
  productBarcode: null,
  linkOrigin: null,
  listDate: '2026-12-01',
  source: 'file',
  barcode: '7501112223334',
  baseUnitCostWithVatE6: 232_000_000,
  costsIncludeVat: true,
  taxRate: SIXTEEN,
  productUnitPriceE4: null,
  productCostE6: null,
};
const NORTH: CatalogItem = { ...PLIERS, id: '019a5f2e-7c40-7b1a-9d2e-3f4a5b6c7d03', supplierName: 'Eléctrica del Norte', supplierCode: '7501112223334', listCostE6: 190_000_000, baseUnitCostE6: 190_000_000 };
const CREATED = { id: 'new', name: 'Pinza', barcodes: ['7501112223334'] } as unknown as ProductDetail;

beforeAll(() => {
  // jsdom has no modal dialogs.
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.setAttribute('open', '');
  };
});

afterEach(cleanup);

function renderDialog(matches: readonly CatalogItem[], name = '') {
  const createProduct = vi.fn((request: NewProductRequest): Promise<CreateProductResult> => Promise.resolve({ status: 'created', product: { ...CREATED, name: request.name } }));
  const findCodeMatches = vi.fn(() => Promise.resolve([...matches]));
  render(
    <NewProductDialog
      posApi={{ findProductByCode: () => Promise.resolve(null) } as unknown as PosApi}
      productApi={{ createProduct } as unknown as ProductAdminApi}
      isOwner
      initialValues={{ ...EMPTY_PRODUCT_FORM, name, barcodes: ['7501112223334'] }}
      onCreated={vi.fn()}
      onCancel={vi.fn()}
      catalogApi={{ findCodeMatches }}
    />,
  );
  return { createProduct, findCodeMatches };
}

describe('the money and the words of a match (E1-66)', () => {
  it('shows the cost of a base unit with the VAT of the product, with integers', () => {
    expect(catalogCostWithVatText(PLIERS, SIXTEEN)).toBe('$232.00');
    expect(catalogCostWithVatText({ ...PLIERS, baseUnitCostE6: 8_550_000 }, SIXTEEN)).toBe('$9.918');
    expect(catalogCostWithVatText(PLIERS, { factor: 'exempt', rateBp: 0 })).toBe('$200.00');
    expect(listDateText('2026-12-01')).toBe('01/12/2026');
  });

  it('fills the cost and an empty name, and never replaces a name that was typed', () => {
    expect(formPatchForCatalogItem(EMPTY_PRODUCT_FORM, PLIERS)).toEqual({ cost: '200.00', name: 'Pinza de electricista 8 pulg' });
    expect(formPatchForCatalogItem({ ...EMPTY_PRODUCT_FORM, name: 'Pinza Truper' }, PLIERS)).toEqual({ cost: '200.00' });
  });
});

describe('the offer to link a new product', () => {
  it('asks about the scanned code, and «Sí» fills the cost with VAT and sends the item with the product', async () => {
    const { createProduct, findCodeMatches } = renderDialog([PLIERS]);
    expect(await screen.findByText(/Este código pertenece a «Pinza de electricista 8 pulg» del catálogo de Ferretera del Centro \(lista del 01\/12\/2026\), costo \$232\.00 con IVA/u)).toBeTruthy();
    expect(findCodeMatches).toHaveBeenCalledWith('7501112223334');
    fireEvent.keyDown(window, { key: 'Enter' });
    expect(await screen.findByText(/Vinculado con «Pinza de electricista 8 pulg» de Ferretera del Centro/u)).toBeTruthy();
    expect(screen.getByLabelText<HTMLInputElement>('Costo con IVA (opcional)').value).toBe('232.00');
    expect(screen.getByLabelText<HTMLInputElement>('Nombre').value).toBe('Pinza de electricista 8 pulg');
    fireEvent.change(screen.getByLabelText('Precio (IVA incluido)'), { target: { value: '350' } });
    fireEvent.keyDown(window, { key: 'F2' });
    await waitFor(() => expect(createProduct).toHaveBeenCalledTimes(1));
    expect(createProduct.mock.calls[0]?.[0]).toMatchObject({ catalogItemId: PLIERS.id, unitCostE6: 200_000_000, name: 'Pinza de electricista 8 pulg' });
  });

  it('changes nothing with «No», and does not ask twice for the same code', async () => {
    const { createProduct, findCodeMatches } = renderDialog([PLIERS], 'Pinza Truper');
    await screen.findByText(/Este código pertenece/u);
    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByText(/Este código pertenece/u)).toBeNull());
    expect(screen.getByLabelText<HTMLInputElement>('Costo con IVA (opcional)').value).toBe('');
    expect(screen.queryByText(/Vinculado con/u)).toBeNull();
    fireEvent.change(screen.getByLabelText('Precio (IVA incluido)'), { target: { value: '350' } });
    fireEvent.keyDown(window, { key: 'F2' });
    await waitFor(() => expect(createProduct).toHaveBeenCalledTimes(1));
    expect(createProduct.mock.calls[0]?.[0]).not.toHaveProperty('catalogItemId');
    expect(findCodeMatches).toHaveBeenCalledTimes(1);
  });

  it('lets the owner choose among several lists with the arrows', async () => {
    const { createProduct } = renderDialog([NORTH, PLIERS], 'Pinza');
    expect(await screen.findByText(/está en varios catálogos/u)).toBeTruthy();
    fireEvent.keyDown(window, { key: 'ArrowDown' });
    fireEvent.keyDown(window, { key: 'Enter' });
    expect(await screen.findByText(/Vinculado con «Pinza de electricista 8 pulg» de Ferretera del Centro/u)).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Precio (IVA incluido)'), { target: { value: '350' } });
    fireEvent.keyDown(window, { key: 'F2' });
    await waitFor(() => expect(createProduct.mock.calls[0]?.[0]).toMatchObject({ catalogItemId: PLIERS.id }));
  });

  it('does not ask when no list has the code', async () => {
    const { findCodeMatches } = renderDialog([]);
    await waitFor(() => expect(findCodeMatches).toHaveBeenCalledTimes(1));
    expect(screen.queryByText(/Este código pertenece/u)).toBeNull();
  });
});
