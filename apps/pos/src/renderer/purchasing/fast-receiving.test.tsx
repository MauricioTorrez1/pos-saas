import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import {
  addToLines,
  orderCostWithoutVatE6,
  otherInvoiceAmountCents,
  readScan,
  receiveEverythingOrdered,
  receivingTotals,
  startingCostE6,
  type ReceivingApi,
  type ReceivingDraft,
  type ReceivingLine,
  type ReceivingProduct,
} from '../../shared/fast-receiving';
import type { ChangePriceResult, PricingApi } from '../../shared/pricing';
import type { Supplier } from '../../shared/supplier-order';
import { readCfdi, scaledDecimal } from './cfdi-invoice';
import { ReceivingDialog } from './ReceivingDialog';
import { compareWithInvoice, costChange, priceInputText, scanQuantity } from './ReceivingPanel';

const SUPPLIER_ID = '019a5f2e-7c40-7b1a-9d2e-aaaaaaaaaaa1';
const ORDER_ID = '019a5f2e-7c40-7b1a-9d2e-cccccccccc01';
const DRAFT_ID = '019a5f2e-7c40-7b1a-9d2e-dddddddddd01';
const SIXTEEN = { factor: 'rate', rateBp: 1600 } as const;

const TAPE: ReceivingProduct = {
  productId: '019a5f2e-7c40-7b1a-9d2e-bbbbbbbbbbb1',
  name: 'Cinta métrica 5 m',
  unit: 'piece',
  taxRate: SIXTEEN,
  barcode: '7501000000011',
  supplierCode: 'CM-5',
  listCostE6: null,
  previousCostE6: 50_000_000,
  stockMilli: 3_000,
  unitPriceE4: 899_000,
};

const GLUE: ReceivingProduct = { ...TAPE, productId: '019a5f2e-7c40-7b1a-9d2e-bbbbbbbbbbb2', name: 'Pegamento blanco 1 litro', barcode: null, supplierCode: 'PEG-1L', listCostE6: 75_000_000, previousCostE6: 80_000_000 };

const TAPE_ON_ORDER: ReceivingLine = { ...TAPE, orderedMilli: 10_000, alreadyReceivedMilli: 4_000, quantityMilli: 0, unitCostE6: 50_000_000, orderCostE6: 50_000_000 };

const SUPPLIER: Supplier = { id: SUPPLIER_ID, name: 'Ferretera del Centro', isActive: true } as Supplier;

const DRAFT: ReceivingDraft = {
  id: DRAFT_ID,
  supplierId: SUPPLIER_ID,
  supplierName: 'Ferretera del Centro',
  orderId: ORDER_ID,
  orderFolio: 7,
  createdAt: '2026-12-16T16:00:00.000Z',
  updatedAt: '2026-12-16T16:00:00.000Z',
  lines: [TAPE_ON_ORDER],
  documentFolio: '',
  documentSubtotalCents: null,
  invoiceTotalCents: null,
  progress: { createdOrderId: null, mainReceiptId: null, extraReceiptId: null },
};

beforeAll(() => {
  // jsdom has no modal dialogs.
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.setAttribute('open', '');
  };
});

afterEach(cleanup);

function apiWith(overrides: Partial<ReceivingApi> = {}): ReceivingApi {
  return {
    openOrders: vi.fn(() => Promise.resolve([{ orderId: ORDER_ID, folio: 7, sentAt: '2026-12-10T16:00:00.000Z', lineCount: 1, partlyReceived: true }])),
    listDrafts: vi.fn(() => Promise.resolve([])),
    getDraft: vi.fn(() => Promise.resolve(DRAFT)),
    start: vi.fn(() => Promise.resolve({ status: 'started' as const, draft: DRAFT })),
    lookup: vi.fn(({ text }) => {
      if (text === '7501000000011' || text === 'CM-5') {
        return Promise.resolve({ status: 'found' as const, product: TAPE, unitsPerScanMilli: 1_000 });
      }
      if (text === 'PEG-1L') {
        return Promise.resolve({ status: 'found' as const, product: GLUE, unitsPerScanMilli: 1_000 });
      }
      if (text === 'pegamento') {
        return Promise.resolve({ status: 'choose' as const, products: [GLUE] });
      }
      return Promise.resolve({ status: 'unknown' as const });
    }),
    saveDraft: vi.fn(() => Promise.resolve({ status: 'saved' as const, updatedAt: '2026-12-16T16:01:00.000Z' })),
    discardDraft: vi.fn(() => Promise.resolve()),
    linkCode: vi.fn(() => Promise.resolve({ status: 'linked' as const, product: GLUE })),
    finish: vi.fn(() => Promise.resolve({ status: 'finished' as const, receipts: [{ folio: 3, orderFolio: 7, isCreatedOrder: false, totalCents: 30_000, differences: [] }] })),
    ...overrides,
  };
}

async function openPanel(api: ReceivingApi, isOwner = true, pricingApi?: PricingApi): Promise<void> {
  render(<ReceivingDialog api={api} listSuppliers={() => Promise.resolve([SUPPLIER])} isOwner={isOwner} {...(pricingApi === undefined ? {} : { pricingApi })} onClose={() => {}} />);
  await waitFor(() => expect(screen.getByRole('option', { name: 'Ferretera del Centro' })).toBeTruthy());
  fireEvent.change(screen.getByRole('combobox', { name: 'Proveedor' }), { target: { value: SUPPLIER_ID } });
  fireEvent.click(await screen.findByRole('button', { name: /PED-0007 · 1 productos · recibido en parte/ }));
  await screen.findByRole('heading', { name: 'Recibir PED-0007 · Ferretera del Centro' });
}

function scanCode(text: string): void {
  const box = screen.getByRole('textbox', { name: 'Código para recibir' });
  fireEvent.change(box, { target: { value: text } });
  fireEvent.keyDown(box, { key: 'Enter' });
}

describe('reading a scan (E1-77)', () => {
  it('splits the count before * from the code', () => {
    expect(readScan(' 7501000000011 ')).toEqual({ countText: '1', code: '7501000000011' });
    expect(readScan('12*CM-5')).toEqual({ countText: '12', code: 'CM-5' });
    expect(readScan('2.5 * CABLE')).toEqual({ countText: '2.5', code: 'CABLE' });
    expect(readScan('*CM-5')).toBeNull();
    expect(readScan('12*')).toBeNull();
    expect(readScan('')).toBeNull();
  });

  it('turns the count into thousandths of the unit, with the pieces of a package', () => {
    expect(scanQuantity('12', 1_000, 'piece')).toEqual({ ok: true, milli: 12_000 });
    expect(scanQuantity('2', 100_000, 'piece')).toEqual({ ok: true, milli: 200_000 });
    expect(scanQuantity('2.5', 1_000, 'meter')).toEqual({ ok: true, milli: 2_500 });
    expect(scanQuantity('2.5', 1_000, 'piece')).toEqual({ ok: false, problem: 'Las piezas van enteras.' });
    expect(scanQuantity('10000', 1_000, 'piece')).toMatchObject({ ok: false });
  });
});

describe('the lines of the panel (E1-77)', () => {
  it('adds to the line of the product, or a new line at the end, and never goes below zero', () => {
    const first = addToLines([TAPE_ON_ORDER], TAPE, 2_000, null);
    expect(first.index).toBe(0);
    expect(first.lines[0]?.quantityMilli).toBe(2_000);
    const second = addToLines(first.lines, GLUE, 1_000, 75_000_000);
    expect(second.index).toBe(1);
    expect(second.lines[1]).toMatchObject({ productId: GLUE.productId, orderedMilli: 0, quantityMilli: 1_000, unitCostE6: 75_000_000 });
    expect(addToLines(second.lines, TAPE, -5_000, null).lines[0]?.quantityMilli).toBe(0);
  });

  it('receives everything that is still missing of the order at its cost', () => {
    expect(receiveEverythingOrdered([{ ...TAPE_ON_ORDER, unitCostE6: null }, { ...GLUE, orderedMilli: 0, alreadyReceivedMilli: 0, quantityMilli: 3_000, unitCostE6: 1, orderCostE6: null }])).toMatchObject([
      { quantityMilli: 6_000, unitCostE6: 50_000_000 },
      { quantityMilli: 3_000, unitCostE6: 1 },
    ]);
  });

  it('adds up before VAT and with VAT line by line, and counts the lines without a cost', () => {
    const lines: ReceivingLine[] = [
      { ...TAPE_ON_ORDER, quantityMilli: 3_000, unitCostE6: 33_333_333 },
      { ...TAPE_ON_ORDER, productId: 'x', taxRate: { factor: 'exempt', rateBp: 0 }, quantityMilli: 1_000, unitCostE6: 10_000_000 },
      { ...TAPE_ON_ORDER, productId: 'y', quantityMilli: 1_000, unitCostE6: null },
    ];
    expect(receivingTotals(lines)).toEqual({ subtotalCents: 11_000, vatCents: 1_600, totalCents: 12_600, linesWithoutCost: 1 });
  });

  it('compares a cost with the last one and the totals with the invoice', () => {
    expect(costChange(50_000_000, 52_500_000)).toEqual({ text: '▲ +5.00 %', direction: 'up' });
    expect(costChange(50_000_000, 45_000_000)).toEqual({ text: '▼ −10.00 %', direction: 'down' });
    expect(costChange(50_000_000, 50_000_000)).toEqual({ text: 'Igual', direction: 'same' });
    expect(costChange(null, 1)).toBeNull();
    expect(compareWithInvoice(10_000, 10_000)).toEqual({ text: 'Coincide con la factura.', matches: true });
    expect(compareWithInvoice(10_000, 10_150)).toEqual({ text: 'Lo recibido suma $1.50 más que la factura.', matches: false });
    expect(compareWithInvoice(null, 1)).toBeNull();
  });
});

describe('the fixes the owner asked for after testing the panel (E1-81)', () => {
  it('reads an order cost that is the F10 cost with VAT as the cost without VAT', () => {
    // F10 keeps $50.00 without VAT and shows $58.00 with it; the owner typed $58.00 in the order.
    expect(orderCostWithoutVatE6(58_000_000, 50_000_000, SIXTEEN)).toBe(50_000_000);
    // A cost with VAT that is not a whole cent still matches F10 to the cent: $10.333333 shows as $11.99 with VAT.
    expect(orderCostWithoutVatE6(11_990_000, 10_333_333, SIXTEEN)).toBe(10_333_333);
    expect(orderCostWithoutVatE6(52_000_000, 50_000_000, SIXTEEN)).toBe(52_000_000);
    expect(orderCostWithoutVatE6(50_000_000, 50_000_000, { factor: 'exempt', rateBp: 0 })).toBe(50_000_000);
    expect(orderCostWithoutVatE6(null, 50_000_000, SIXTEEN)).toBeNull();
    expect(orderCostWithoutVatE6(58_000_000, null, SIXTEEN)).toBe(58_000_000);
  });

  it('starts a line at the cost of F10, then the list of the supplier, then the order', () => {
    expect(startingCostE6({ previousCostE6: 80_000_000, listCostE6: 75_000_000 }, 70_000_000)).toBe(80_000_000);
    expect(startingCostE6({ previousCostE6: null, listCostE6: 75_000_000 }, 70_000_000)).toBe(75_000_000);
    expect(startingCostE6({ previousCostE6: null, listCostE6: null }, 70_000_000)).toBe(70_000_000);
    expect(startingCostE6({ previousCostE6: null, listCostE6: null })).toBeNull();
  });

  it('works out the other invoice amount with the VAT of the lines, or 16 % without lines', () => {
    expect(otherInvoiceAmountCents(116_00, 'total', [])).toBe(100_00);
    expect(otherInvoiceAmountCents(100_00, 'subtotal', [])).toBe(116_00);
    // $100 at 16 % and $100 exempt: $200 before VAT and $216 with it.
    const mixed: ReceivingLine[] = [
      { ...TAPE_ON_ORDER, quantityMilli: 1_000, unitCostE6: 100_000_000 },
      { ...TAPE_ON_ORDER, productId: GLUE.productId, taxRate: { factor: 'exempt', rateBp: 0 }, quantityMilli: 1_000, unitCostE6: 100_000_000 },
    ];
    expect(otherInvoiceAmountCents(216_00, 'total', mixed)).toBe(200_00);
    expect(otherInvoiceAmountCents(200_00, 'subtotal', mixed)).toBe(216_00);
    expect(otherInvoiceAmountCents(1_00, 'total', [])).toBe(86);
  });

  it('writes a price as the text of its box', () => {
    expect(priceInputText(899_000)).toBe('89.90');
    expect(priceInputText(125_000)).toBe('12.50');
    expect(priceInputText(31_416)).toBe('3.1416');
    expect(priceInputText(12_345)).toBe('1.2345');
    expect(priceInputText(10_000)).toBe('1.00');
  });
});

describe('reading an invoice XML (CFDI)', () => {
  const cfdi = `<?xml version="1.0" encoding="UTF-8"?>
    <cfdi:Comprobante xmlns:cfdi="http://www.sat.gob.mx/cfd/4" Version="4.0" Serie="A" Folio="1234" SubTotal="1000.00" Descuento="50.00" Total="1102.00">
      <cfdi:Conceptos>
        <cfdi:Concepto NoIdentificacion="CM-5" Descripcion="Cinta" Cantidad="10" ValorUnitario="50.00" Importe="500.00"/>
        <cfdi:Concepto NoIdentificacion="PEG-1L" Descripcion="Pegamento" Cantidad="4.000000" ValorUnitario="125.000000" Importe="500.000000" Descuento="50.00"/>
        <cfdi:Concepto Descripcion="Flete" Cantidad="1" ValorUnitario="0" Importe="0"/>
      </cfdi:Conceptos>
    </cfdi:Comprobante>`;

  it('reads the folio, the totals and each concept net of its discount, with whole numbers', () => {
    expect(readCfdi(cfdi)).toEqual({
      folio: 'A-1234',
      subtotalCents: 95_000,
      totalCents: 110_200,
      concepts: [
        { code: 'CM-5', description: 'Cinta', quantityMilli: 10_000, unitCostE6: 50_000_000 },
        { code: 'PEG-1L', description: 'Pegamento', quantityMilli: 4_000, unitCostE6: 112_500_000 },
        { code: null, description: 'Flete', quantityMilli: 1_000, unitCostE6: 0 },
      ],
    });
  });

  it('refuses a file that is not a CFDI or has an amount it cannot read', () => {
    expect(readCfdi('<factura/>')).toBeNull();
    expect(readCfdi('not xml')).toBeNull();
    expect(readCfdi(cfdi.replace('Total="1102.00"', 'Total="mil"'))).toBeNull();
    expect(scaledDecimal('12.3456785', 6)).toBe(12_345_679n);
    expect(scaledDecimal('-1', 2)).toBeNull();
  });
});

// The first test pays for loading the dialog and its screens, which a busy runner takes seconds to do.
describe('the fast receiving panel (E1-77)', { timeout: 20_000 }, () => {
  it('opens an order of the supplier, adds one per scan, and + and − change the line just scanned', async () => {
    const api = apiWith();
    await openPanel(api);

    expect(api.start).toHaveBeenCalledWith({ supplierId: SUPPLIER_ID, orderId: ORDER_ID });
    scanCode('7501000000011');
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'Llega de Cinta métrica 5 m' })).toHaveProperty('value', '1'));
    scanCode('3*CM-5');
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'Llega de Cinta métrica 5 m' })).toHaveProperty('value', '4'));
    const box = screen.getByRole('textbox', { name: 'Código para recibir' });
    fireEvent.keyDown(box, { key: '+' });
    fireEvent.keyDown(box, { key: '+' });
    fireEvent.keyDown(box, { key: '-' });
    expect(screen.getByRole('textbox', { name: 'Llega de Cinta métrica 5 m' })).toHaveProperty('value', '5');
    expect(screen.getByRole('row', { name: 'Cinta métrica 5 m' }).getAttribute('aria-selected')).toBe('true');
    await waitFor(() => expect(api.saveDraft).toHaveBeenCalled());
  });

  it('computes the cost without VAT from the one with VAT, shows the change against the last cost, and checks the invoice', async () => {
    await openPanel(apiWith());
    scanCode('2*7501000000011');
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'Llega de Cinta métrica 5 m' })).toHaveProperty('value', '2'));

    fireEvent.change(screen.getByRole('textbox', { name: 'Costo con IVA de Cinta métrica 5 m' }), { target: { value: '63.80' } });
    expect(screen.getByRole('textbox', { name: 'Costo sin IVA de Cinta métrica 5 m' })).toHaveProperty('value', '55.00');
    expect(screen.getByLabelText('Cambio de costo de Cinta métrica 5 m').textContent).toBe('▲ +10.00 %');
    fireEvent.change(screen.getByRole('textbox', { name: 'Total de la factura c/IVA' }), { target: { value: '127.60' } });
    expect(screen.getByRole('status', { name: 'Comparación del total' }).textContent).toBe('Coincide con la factura.');
    fireEvent.change(screen.getByRole('textbox', { name: 'Subtotal de la factura s/IVA' }), { target: { value: '100' } });
    expect(screen.getByRole('status', { name: 'Comparación del subtotal' }).textContent).toBe('Lo recibido suma $10.00 más que la factura.');
  });

  it('receives everything ordered with F4 and finishes with F2', async () => {
    const api = apiWith();
    await openPanel(api);

    fireEvent.keyDown(window, { key: 'F4' });
    expect(screen.getByRole('textbox', { name: 'Llega de Cinta métrica 5 m' })).toHaveProperty('value', '6');
    fireEvent.keyDown(window, { key: 'F2' });

    await screen.findByRole('heading', { name: 'Recepción terminada' });
    expect(screen.getByRole('status').textContent).toContain('REC-0003 entró al inventario por $300.00 antes de IVA, contra PED-0007.');
    expect(api.saveDraft).toHaveBeenCalledWith({ draftId: DRAFT_ID, content: expect.objectContaining({ lines: [expect.objectContaining({ quantityMilli: 6_000 })] }) });
    expect(api.finish).toHaveBeenCalledWith({ draftId: DRAFT_ID });
  });

  it('offers to pick when words match several products, and a product not on the order is a new line', async () => {
    await openPanel(apiWith());
    scanCode('pegamento');
    fireEvent.click(await screen.findByRole('button', { name: /Pegamento blanco 1 litro/ }));

    expect(screen.getByRole('textbox', { name: 'Llega de Pegamento blanco 1 litro' })).toHaveProperty('value', '1');
    // A new line starts at the cost of F10 ($80.00), not at the list of the supplier (E1-81).
    expect(screen.getByRole('textbox', { name: 'Costo sin IVA de Pegamento blanco 1 litro' })).toHaveProperty('value', '80.00');
    expect(within(screen.getByRole('row', { name: 'Pegamento blanco 1 litro' })).getByText('No pedido')).toBeTruthy();
  });

  it('links an unknown code to a product the person finds, with the PIN of the owner for a cashier', async () => {
    const api = apiWith();
    await openPanel(api, false);
    scanCode('5*XYZ-404');
    const region = await screen.findByRole('region', { name: 'Código desconocido' });
    expect(region.textContent).toContain('No encontramos «XYZ-404»');

    fireEvent.change(screen.getByLabelText('PIN del dueño'), { target: { value: '4321' } });
    const search = screen.getByRole('textbox', { name: 'Buscar el producto para ligar el código' });
    fireEvent.change(search, { target: { value: 'pegamento' } });
    fireEvent.keyDown(search, { key: 'Enter' });
    fireEvent.click(await screen.findByRole('button', { name: 'Ligar a Pegamento blanco 1 litro' }));

    await waitFor(() => expect(screen.getByRole('textbox', { name: 'Llega de Pegamento blanco 1 litro' })).toHaveProperty('value', '5'));
    expect(api.linkCode).toHaveBeenCalledWith({ supplierId: SUPPLIER_ID, productId: GLUE.productId, code: 'XYZ-404', ownerPin: '4321' });
  });

  it('asks a cashier for the PIN before finishing, and says what the refusal means', async () => {
    const api = apiWith({ finish: vi.fn(() => Promise.resolve({ status: 'wrong_pin' as const, attemptsLeft: 2 })) });
    await openPanel(api, false);
    fireEvent.keyDown(window, { key: 'F2' });
    expect(screen.getByRole('alert').textContent).toBe('Pídele al dueño que escriba su PIN para terminar.');

    fireEvent.change(screen.getByLabelText('PIN del dueño'), { target: { value: '0000' } });
    fireEvent.keyDown(window, { key: 'F2' });
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('PIN del dueño incorrecto. Quedan 2 intentos.'));
  });

  it('shows the stock and the sale price of each line, and the owner changes the price there (E1-81)', async () => {
    const changePrice = vi.fn((): Promise<ChangePriceResult> => Promise.resolve({ status: 'changed', previousUnitPriceE4: 899_000, product: { unitPriceE4: 950_000 } as never }));
    const pricingApi = { changePrice } as unknown as PricingApi;
    await openPanel(apiWith(), true, pricingApi);

    expect(screen.getByLabelText('Existencia de Cinta métrica 5 m').textContent).toContain('3');
    const price = screen.getByRole('textbox', { name: 'Precio de venta de Cinta métrica 5 m' });
    expect(price).toHaveProperty('value', '89.90');
    fireEvent.change(price, { target: { value: '95' } });
    fireEvent.keyDown(price, { key: 'Enter' });

    await waitFor(() => expect(changePrice).toHaveBeenCalledWith({ productId: TAPE.productId, previousUnitPriceE4: 899_000, newUnitPriceE4: 950_000 }));
    expect(await screen.findByText('Precio de Cinta métrica 5 m: $89.90 → $95.00.')).toBeTruthy();
    expect(screen.getByRole('textbox', { name: 'Precio de venta de Cinta métrica 5 m' })).toHaveProperty('value', '95.00');
  });

  it('sends the PIN of the owner when a cashier changes a price, and keeps what was typed when it is refused (E1-81)', async () => {
    const changePrice = vi.fn((): Promise<ChangePriceResult> => Promise.resolve({ status: 'wrong_pin', attemptsLeft: 2 }));
    await openPanel(apiWith(), false, { changePrice } as unknown as PricingApi);

    fireEvent.change(screen.getByLabelText('PIN del dueño'), { target: { value: '1234' } });
    const price = screen.getByRole('textbox', { name: 'Precio de venta de Cinta métrica 5 m' });
    fireEvent.change(price, { target: { value: '95' } });
    fireEvent.blur(price);

    await waitFor(() => expect(changePrice).toHaveBeenCalledWith({ productId: TAPE.productId, previousUnitPriceE4: 899_000, newUnitPriceE4: 950_000, ownerPin: '1234' }));
    expect(await screen.findByText(/PIN del dueño incorrecto\. Quedan 2 intentos/)).toBeTruthy();
    expect(screen.getByRole('textbox', { name: 'Precio de venta de Cinta métrica 5 m' })).toHaveProperty('value', '95');
  });

  it('writes the subtotal from the total of the invoice and the total from the subtotal (E1-81)', async () => {
    await openPanel(apiWith());
    scanCode('2*7501000000011');
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'Llega de Cinta métrica 5 m' })).toHaveProperty('value', '2'));

    fireEvent.change(screen.getByRole('textbox', { name: 'Total de la factura c/IVA' }), { target: { value: '116' } });
    expect(screen.getByRole('textbox', { name: 'Subtotal de la factura s/IVA' })).toHaveProperty('value', '100.00');
    fireEvent.change(screen.getByRole('textbox', { name: 'Subtotal de la factura s/IVA' }), { target: { value: '50' } });
    expect(screen.getByRole('textbox', { name: 'Total de la factura c/IVA' })).toHaveProperty('value', '58.00');
    // A new scan does not write over what was typed: only editing the other box does.
    scanCode('7501000000011');
    await waitFor(() => expect(screen.getByRole('textbox', { name: 'Llega de Cinta métrica 5 m' })).toHaveProperty('value', '3'));
    expect(screen.getByRole('textbox', { name: 'Subtotal de la factura s/IVA' })).toHaveProperty('value', '50');
    expect(screen.getByRole('textbox', { name: 'Total de la factura c/IVA' })).toHaveProperty('value', '58.00');
  });

  it('lists the receipts in progress to resume or discard', async () => {
    const api = apiWith({ listDrafts: vi.fn(() => Promise.resolve([{ id: DRAFT_ID, supplierName: 'Ferretera del Centro', orderFolio: 7, lineCount: 2, updatedAt: '2026-12-16T16:00:00.000Z' }])) });
    render(<ReceivingDialog api={api} listSuppliers={() => Promise.resolve([SUPPLIER])} isOwner onClose={() => {}} />);

    fireEvent.click(await screen.findByRole('button', { name: /Retomar Ferretera del Centro · PED-0007 · 2 productos/ }));
    await screen.findByRole('heading', { name: 'Recibir PED-0007 · Ferretera del Centro' });
    expect(api.getDraft).toHaveBeenCalledWith(DRAFT_ID);
  });
});
