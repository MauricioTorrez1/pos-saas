import { describe, expect, it } from 'vitest';
import type { ControlledSale, DiningTable } from './business-api';
import { controlledSalesCsv, firstFreeCell, mapOf, mergeStationProducts, moduleRow, quantityText, readName, readTableForm, reportRange } from './business';

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  Object.entries(fields).forEach(([name, value]) => data.set(name, value));
  return data;
}

function table(x: number, y: number, active = true): DiningTable {
  return { id: `t-${x}-${y}`, branchId: 'b', name: `${x}${y}`, area: null, seats: 4, x, y, active };
}

describe('the tables editor (F4-19)', () => {
  it('reads a table as the core accepts it', () => {
    expect(readTableForm(form({ name: ' 5 ', area: '', seats: '4', x: '11', y: '7' }))).toEqual({ name: '5', area: null, seats: 4, x: 11, y: 7 });
    expect(readTableForm(form({ name: 'Terraza 1', area: ' Terraza ', seats: '2', x: '0', y: '0' }))?.area).toBe('Terraza');
    expect(readTableForm(form({ name: '5', area: '', seats: '31', x: '0', y: '0' }))).toBeNull();
    expect(readTableForm(form({ name: '5', area: '', seats: '4', x: '12', y: '0' }))).toBeNull();
    expect(readTableForm(form({ name: '', area: '', seats: '4', x: '0', y: '0' }))).toBeNull();
    expect(readName('x'.repeat(41))).toBeNull();
  });

  it('places the active tables on the map and finds the first free cell', () => {
    const tables = [table(0, 0), table(1, 0), table(2, 0, false)];
    const map = mapOf(tables);
    expect(map[0]![0]?.id).toBe('t-0-0');
    expect(map[0]![2]).toBeNull();
    expect(firstFreeCell(tables)).toEqual({ x: 2, y: 0 });
    const full = Array.from({ length: 96 }, (_, index) => table(index % 12, Math.floor(index / 12)));
    expect(firstFreeCell(full)).toBeNull();
  });

  it('keeps the products of a station the screen did not show', () => {
    expect(mergeStationProducts(['a', 'b', 'c'], ['b', 'c', 'd'], ['c', 'd'])).toEqual(['a', 'c', 'd']);
  });
});

describe('the controlled sales report (F4-21)', () => {
  const sale: ControlledSale = {
    saleId: 's', folio: 12, registerCode: 'T1', businessDate: '2027-01-11', completedAt: '2027-01-11T17:00:00Z',
    productId: 'p', productName: 'Amoxicilina 500 mg, "caja"', unit: 'piece', quantityMilli: 2000,
    doctorName: '=Dr. Pérez', doctorLicense: '1234567', issuedOn: '2027-01-10', folioOnRx: null, retained: true, cashierName: 'Rosa',
  };

  it('writes a CSV that a spreadsheet opens without running a formula', () => {
    const csv = controlledSalesCsv([sale]);
    expect(csv.split('\r\n')[0]).toBe('Día,Caja,Folio,Producto,Cantidad,Médico,Cédula,Fecha de receta,Folio de receta,Retenida,Vendió');
    expect(csv).toContain('"Amoxicilina 500 mg, ""caja"""');
    expect(csv).toContain(",'=Dr. Pérez,");
    expect(csv).toContain(',2 pza,');
    expect(csv).toContain(',Sí,Rosa');
  });

  it('reads the range, and falls back to the last 30 days', () => {
    expect(reportRange('2027-01-01', '2027-01-31', '2027-02-01')).toEqual({ from: '2027-01-01', to: '2027-01-31' });
    expect(reportRange('2027-02-01', '2027-01-01', '2027-02-01')).toEqual({ from: '2027-01-03', to: '2027-02-01' });
    expect(reportRange(undefined, undefined, '2027-02-01').to).toBe('2027-02-01');
    expect(quantityText(1500, 'kilogram')).toBe('1.500 kilogram');
  });
});

describe('moduleRow (ADR 0160)', () => {
  const free = { plan: 'free', planName: 'Gratis', available: { dining: false, pharmacy: false } };
  const basic = { plan: 'basic', planName: 'Básico', available: { dining: true, pharmacy: true } };

  it('lets the owner turn on a module the plan includes', () => {
    expect(moduleRow('dining', false, basic)).toEqual({ canToggle: true, planNote: null });
  });

  it('shows a module the plan leaves out as unavailable, without the button', () => {
    expect(moduleRow('dining', false, free)).toEqual({ canToggle: false, planNote: 'No está incluido en tu plan Gratis.' });
  });

  it('keeps a module already on and lets the owner turn it off, warning it will not come back', () => {
    const row = moduleRow('pharmacy', true, free);
    expect(row.canToggle).toBe(true);
    expect(row.planNote).toContain('no podrás volver a encenderlo');
  });

  it('leaves the row as it was when the plan cannot be read: the core still refuses', () => {
    expect(moduleRow('dining', false, null)).toEqual({ canToggle: true, planNote: null });
  });
});
