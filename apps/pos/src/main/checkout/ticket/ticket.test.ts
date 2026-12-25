import { lineTotals, quantityOf, saleTotals, taxRateOf } from '@pos-saas/money';
import { describe, expect, it } from 'vitest';

import { DEFAULT_TICKET_DESIGN } from '../../../shared/register-tools';
import { EscPosBuilder } from './escpos';
import { formatFolio, layoutTicket, renderTicket, TICKET_COLUMNS, type TicketData } from './ticket';

const SIXTEEN = taxRateOf('rate', 1600);
const EXEMPT = taxRateOf('exempt', 0);

function ticketLine(name: string, milli: number, unit: 'piece' | 'meter', unitPriceE4: number, taxRate = SIXTEEN): TicketData['lines'][number] {
  const quantity = quantityOf(milli, unit);
  return { name, quantity, unitPriceE4, totalCents: lineTotals(unitPriceE4, quantity, taxRate).totalCents };
}

function aTicket(overrides: Partial<TicketData> = {}): TicketData {
  const lines = [ticketLine('Cable THW', 3275, 'meter', 125_000), ticketLine('Martillo uña curva 16 oz', 1000, 'piece', 1_160_000)];
  const { subtotalCents, taxGroups, totalCents } = saleTotals(
    lines.map((line) => ({ totalCents: line.totalCents, taxRate: SIXTEEN })),
  );
  return {
    businessName: 'Tlapalería Torres',
    folio: 'T1-000123',
    completedAt: '2026-11-08T20:05:00.000Z',
    lines,
    subtotalCents,
    taxGroups,
    totalCents,
    payments: [
      { method: 'cash', amountCents: 10000, reference: null },
      { method: 'transfer', amountCents: totalCents - 10000, reference: 'SPEI-778812' },
    ],
    changeCents: 0,
    isReprint: false,
    ...overrides,
  };
}

describe('formatFolio', () => {
  it('writes the short folio of a sale with the code of the register and six digits', () => {
    expect(formatFolio(123)).toBe('T1-000123');
    expect(formatFolio(1)).toBe('T1-000001');
    expect(formatFolio(1_234_567)).toBe('T1-1234567');
  });

  it.each([[0], [-1], [1.5]])('refuses %s', (number) => {
    expect(() => formatFolio(number)).toThrow(RangeError);
  });
});

describe('layoutTicket', () => {
  it('never passes the width of the paper, even with a long name and a large amount', () => {
    const long = ticketLine('Tornillo para madera de cabeza plana cincado de 2 pulgadas caja mayoreo', 1000, 'piece', 99_999_900);

    const lines = layoutTicket(aTicket({ lines: [long], businessName: 'Tlapalería y Ferretería La Esperanza del Centro S.A.' }));

    expect(lines.every((line) => [...line].length <= TICKET_COLUMNS)).toBe(true);
  });

  it('shows the business, the folio, and the date', () => {
    const lines = layoutTicket(aTicket());

    expect(lines[0]).toContain('Tlapalería Torres');
    expect(lines.join('\n')).toContain('Folio T1-000123');
    expect(lines.join('\n')).toMatch(/2026/);
  });

  it('prints the name of the business the owner typed, and the register name when it is left empty (E1-50)', () => {
    expect(layoutTicket(aTicket(), { ...DEFAULT_TICKET_DESIGN, businessName: '  Ferretería Don Mau ' })[0]?.trim()).toBe('Ferretería Don Mau');
    expect(layoutTicket(aTicket(), { ...DEFAULT_TICKET_DESIGN, businessName: '   ' })[0]?.trim()).toBe('Tlapalería Torres');
  });

  it('writes every amount with the currency the owner chose, and the peso sign by default (E1-50)', () => {
    const plain = layoutTicket(aTicket()).join('\n');
    const withCode = layoutTicket(aTicket(), { ...DEFAULT_TICKET_DESIGN, currency: 'symbol_code' }).join('\n');
    const codeOnly = layoutTicket(aTicket(), { ...DEFAULT_TICKET_DESIGN, currency: 'code' }).join('\n');

    expect(plain).not.toContain('MXN');
    expect(withCode).toMatch(/TOTAL +\$[\d,]+\.\d\d MXN/u);
    expect(withCode).toContain('$12.50 MXN');
    expect(codeOnly).toMatch(/TOTAL +MXN [\d,]+\.\d\d/u);
    expect(codeOnly).not.toContain('$');
    for (const line of codeOnly.split('\n')) {
      expect(line.length).toBeLessThanOrEqual(TICKET_COLUMNS);
    }
  });

  it('shows each product with its quantity, its unit price, and its amount', () => {
    const text = layoutTicket(aTicket()).join('\n');

    expect(text).toMatch(/Cable THW\s+\$40\.94/);
    expect(text).toContain('3.275 m x $12.50');
    expect(text).toMatch(/Martillo uña curva 16 oz\s+\$116\.00/);
    expect(text).toContain('1 pza x $116.00');
  });

  it('shows the base, the VAT of each rate, and the total', () => {
    const text = layoutTicket(aTicket()).join('\n');

    expect(text).toMatch(/Subtotal\s+\$135\.29/);
    expect(text).toMatch(/IVA 16%\s+\$21\.65/);
    expect(text).toMatch(/TOTAL\s+\$156\.94/);
  });

  it('says Sin IVA for exempt products and lists each rate on its own line', () => {
    const exempt = ticketLine('Libro', 1000, 'piece', 700_000, EXEMPT);
    const lines = [ticketLine('Martillo', 1000, 'piece', 1_160_000), exempt];
    const { subtotalCents, taxGroups, totalCents } = saleTotals([
      { totalCents: lines[0]!.totalCents, taxRate: SIXTEEN },
      { totalCents: exempt.totalCents, taxRate: EXEMPT },
    ]);

    const text = layoutTicket(aTicket({ lines, subtotalCents, taxGroups, totalCents, payments: [{ method: 'cash', amountCents: totalCents, reference: null }] })).join('\n');

    expect(text).toMatch(/IVA 16%\s+\$16\.00/);
    expect(text).toMatch(/Exento\s+Sin IVA/);
  });

  it('shows each payment, with the reference of a transfer and the change', () => {
    const text = layoutTicket(aTicket({ payments: [{ method: 'cash', amountCents: 15694, reference: null }], changeCents: 4306 })).join('\n');

    expect(text).toMatch(/Efectivo\s+\$156\.94/);
    expect(text).toMatch(/Cambio\s+\$43\.06/);
    expect(layoutTicket(aTicket()).join('\n')).toMatch(/Transferencia SPEI-778812\s+\$56\.94/);
  });

  it('prints the local folio under a card payment, and nothing under the others (E1-83)', () => {
    const payments = [
      { method: 'cash', amountCents: 5694, reference: null },
      { method: 'card_manual', amountCents: 10000, reference: 'A48291', localFolio: 'TLAPC10000001' },
    ] as const;
    const lines = layoutTicket(aTicket({ payments }));

    const card = lines.findIndex((line) => line.includes('Tarjeta folio A48291'));
    expect(card).toBeGreaterThan(-1);
    expect(lines[card + 1]?.trim()).toBe('Folio local TLAPC10000001');
    expect(lines.filter((line) => line.includes('Folio local'))).toHaveLength(1);
  });

  it('leaves out the change when there is none, and when it is unknown on a reprint', () => {
    expect(layoutTicket(aTicket()).join('\n')).not.toContain('Cambio');
    expect(layoutTicket(aTicket({ changeCents: null, isReprint: true })).join('\n')).not.toContain('Cambio');
  });

  it('marks a reprint, so it cannot pass for the original', () => {
    expect(layoutTicket(aTicket({ isReprint: true })).join('\n')).toContain('REIMPRESIÓN');
    expect(layoutTicket(aTicket()).join('\n')).not.toContain('REIMPRESIÓN');
  });

  it('shows the authorization code of a card, and nothing else about it', () => {
    const text = layoutTicket(aTicket({ payments: [{ method: 'card', amountCents: 15694, reference: '482913' }] })).join('\n');

    expect(text).toMatch(/Tarjeta folio 482913\s+\$156\.94/);
  });
});

describe('a line counted in pieces of a product stocked by the kilo (E1-75)', () => {
  const nails: TicketData['lines'][number] = {
    name: 'Clavo 2"',
    quantity: quantityOf(300, 'kilogram'),
    unitPriceE4: 833_333,
    totalCents: 2_500,
    countedAs: { text: '25 × Pieza', priceEachE4: 10_000 },
  };

  it('prints how many pieces at the price of one, with the weight that left the stock', () => {
    const lines = layoutTicket(aTicket({ lines: [nails] }), { ...DEFAULT_TICKET_DESIGN, showUnitPrice: true });

    expect(lines.some((line) => line.includes('Clavo 2"') && line.includes('$25.00'))).toBe(true);
    expect(lines).toContain('  25 × Pieza a $1.00 (0.300 kg)');
  });

  it('prints the count before the name when the ticket hides unit prices', () => {
    const lines = layoutTicket(aTicket({ lines: [nails] }), { ...DEFAULT_TICKET_DESIGN, showUnitPrice: false });

    expect(lines.some((line) => line.startsWith('25 × Pieza (0.300 kg) Clavo 2"'))).toBe(true);
  });
});

describe('renderTicket', () => {
  it('starts with a reset, ends with a cut, and has the text of the layout between them', () => {
    const bytes = renderTicket(aTicket());

    expect([...bytes.slice(0, 5)]).toEqual([0x1b, 0x40, 0x1b, 0x74, 19]);
    expect([...bytes.slice(-4)]).toEqual([0x1d, 0x56, 0x42, 0]);
    const readable = new TextDecoder('latin1').decode(bytes);
    expect(readable).toContain('Cable THW');
    expect(readable).toContain('TOTAL');
  });

  it('prints the same bytes for the same sale, so a reprint matches the original', () => {
    expect([...renderTicket(aTicket())]).toEqual([...renderTicket(aTicket())]);
  });

  it('is built with the same commands as the builder', () => {
    const expected = new EscPosBuilder().initialize().toBytes();

    expect([...renderTicket(aTicket()).slice(0, expected.length)]).toEqual([...expected]);
  });

  it('prints in the narrow font with more letters per line when the design asks for font B', () => {
    const design = { ...DEFAULT_TICKET_DESIGN, font: 'b' as const };
    const bytes = [...renderTicket(aTicket(), design)];

    expect(bytes.slice(5, 8)).toEqual([0x1b, 0x4d, 1]);
    expect(layoutTicket(aTicket(), design).every((line) => [...line].length <= 64)).toBe(true);
    expect(layoutTicket(aTicket(), design).some((line) => [...line].length > 48)).toBe(true);
  });

  it('prints every letter twice as tall, and the big total twice as wide on top of that', () => {
    const bytes = [...renderTicket(aTicket(), { ...DEFAULT_TICKET_DESIGN, textSize: 'tall', bigTotal: true })];

    expect(bytes.slice(5, 8)).toEqual([0x1d, 0x21, 0x01]);
    const text = bytes.join(',');
    expect(text).toContain([0x1d, 0x21, 0x11].join(','));
  });

  it('fits half the letters in a line when the letters are large', () => {
    const lines = layoutTicket(aTicket(), { ...DEFAULT_TICKET_DESIGN, textSize: 'large' });

    expect(lines.every((line) => [...line].length <= 24)).toBe(true);
  });
});

describe('the self-invoicing section (F2-01)', () => {
  const withPortal = { ...DEFAULT_TICKET_DESIGN, selfInvoiceUrl: 'https://panel.tlapaleria-torres.example.mx/factura' };

  it('prints the portal, the code in groups of four and a QR only when the owner set the address', () => {
    const lines = layoutTicket(aTicket({ selfInvoiceCode: 'PF2XDSZR14D2' }), withPortal);

    expect(lines).toContain('Factura en línea:');
    expect(lines.join('\n')).toContain('Código: PF2X-DSZR-14D2');
    expect(lines).toContain('[QR para facturar]');
    expect(layoutTicket(aTicket({ selfInvoiceCode: 'PF2XDSZR14D2' }))).not.toContain('Factura en línea:');
  });

  it('splits an address longer than the paper instead of cutting it', () => {
    const lines = layoutTicket(aTicket({ selfInvoiceCode: 'PF2XDSZR14D2' }), { ...withPortal, columns: 32 });

    expect(lines.every((line) => [...line].length <= 32)).toBe(true);
    expect(lines.join('')).toContain(withPortal.selfInvoiceUrl);
  });

  it('puts the address with the code in the QR the printer draws', () => {
    const bytes = renderTicket(aTicket({ selfInvoiceCode: 'PF2XDSZR14D2' }), withPortal);
    const text = new TextDecoder('latin1').decode(bytes);

    expect(text).toContain(`${withPortal.selfInvoiceUrl}?codigo=PF2XDSZR14D2`);
    expect(text).not.toContain('[QR para facturar]');
  });
});

describe('promotions on the ticket (F3-14)', () => {
  it('prints each promotion under its line and what the customer saved in all', () => {
    const brushes = { ...ticketLine('Brocha de 4 pulgadas', 3000, 'piece', 500_000), totalCents: 10_000, promotions: [{ name: '3x2 en brochas', discountCents: 5_000 }] };
    const { subtotalCents, taxGroups, totalCents } = saleTotals([{ totalCents: 10_000, taxRate: SIXTEEN }]);

    const lines = layoutTicket(aTicket({ lines: [brushes], subtotalCents, taxGroups, totalCents, payments: [{ method: 'cash', amountCents: totalCents, reference: null }] }));

    const promotion = lines.findIndex((line) => line.includes('3x2 en brochas'));
    expect(promotion).toBeGreaterThan(lines.findIndex((line) => line.includes('Brocha de 4 pulgadas')));
    expect(lines[promotion]).toMatch(/-\$50\.00$/);
    expect(lines.some((line) => line.startsWith('Ahorro en promociones') && line.endsWith('$50.00'))).toBe(true);
    expect(lines.every((line) => [...line].length <= TICKET_COLUMNS)).toBe(true);
  });

  it('prints no savings line when nothing was on promotion', () => {
    expect(layoutTicket(aTicket()).some((line) => line.includes('Ahorro en promociones'))).toBe(false);
  });
});
