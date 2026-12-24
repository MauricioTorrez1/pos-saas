import { describe, expect, it } from 'vitest';
import type { WorkbookSheet } from './types';
import { columnLetter, columnsFromForm, columnsProblem, initialSheet, isWorkbook, workbookQuery } from './workbook';

function sheet(name: string, suggested: WorkbookSheet['suggested'], hidden = false): WorkbookSheet {
  return { name, hidden, rows: [], suggested };
}

describe('isWorkbook', () => {
  it('knows an .xlsx by its ZIP signature, whatever its name', () => {
    expect(isWorkbook(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14]))).toBe(true);
    expect(isWorkbook(new TextEncoder().encode('Código,Nombre'))).toBe(false);
    expect(isWorkbook(new Uint8Array([0x50, 0x4b]))).toBe(false);
  });
});

describe('columnLetter', () => {
  it('names columns as Excel does', () => {
    expect([0, 1, 25, 26, 27, 51, 52, 701, 702].map(columnLetter)).toEqual([
      'A', 'B', 'Z', 'AA', 'AB', 'AZ', 'BA', 'ZZ', 'AAA',
    ]);
  });
});

describe('initialSheet', () => {
  it('prefers the first visible sheet whose titles name code, name and price', () => {
    const sheets = [
      sheet('Notas', {}),
      sheet('Oculta', { code: 0, name: 1, price: 2 }, true),
      sheet('Productos', { code: 0, name: 1, price: 2 }),
    ];

    expect(initialSheet(sheets)).toBe(2);
  });

  it('falls back to the first visible sheet, then to the first', () => {
    expect(initialSheet([sheet('Oculta', {}, true), sheet('Notas', {})])).toBe(1);
    expect(initialSheet([sheet('Oculta', {}, true)])).toBe(0);
    expect(initialSheet([])).toBe(-1);
  });
});

describe('columnsProblem', () => {
  it('names the required fields that lack a column', () => {
    expect(columnsProblem({ code: 0 })).toBe('Elige la columna de: Nombre del producto, Precio de venta.');
  });

  it('refuses a column used for two fields', () => {
    expect(columnsProblem({ code: 0, name: 1, price: 1 })).toContain('misma columna');
  });

  it('accepts the three required fields on distinct columns', () => {
    expect(columnsProblem({ code: 0, name: 1, price: 2, tax: 4 })).toBeNull();
  });
});

describe('workbookQuery', () => {
  it('sends only the fields that have a column', () => {
    expect(workbookQuery('Precios 2026', { code: 3, name: 0, price: 1 }, true)).toBe(
      'sheet=Precios+2026&dryRun=true&code=3&name=0&price=1',
    );
  });
});

describe('columnsFromForm', () => {
  it('keeps column numbers and drops empty or odd values', () => {
    const form: Record<string, string> = { 'column.code': '0', 'column.name': '12', 'column.price': '', 'column.tax': '-1' };

    expect(columnsFromForm((name) => form[name] ?? '')).toEqual({ code: 0, name: 12 });
  });
});
