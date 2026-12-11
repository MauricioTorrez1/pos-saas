import { pesosLabel, pesosText } from '../../shared/dashboard-format';
import { DAY_SALE_METHOD_LABELS, daySaleStatusLabel, type DaySale, type DaySalesList } from '../../shared/day-sales';
import type { Cell, Sheet } from '../export/xlsx';
import { escapeHtml, pdfPage, table } from './dashboard-export';

const TIME = new Intl.DateTimeFormat('es-MX', { timeStyle: 'short' });
const MOMENT = new Intl.DateTimeFormat('es-MX', { dateStyle: 'short', timeStyle: 'short' });

const money = (cents: number): Cell => ({ decimal: pesosText(cents), format: 'money' });
const count = (value: number): Cell => ({ decimal: String(value), format: 'integer' });
const heading = (text: string): Cell => ({ heading: text });

/**
 * Says what a sale is in words: its state, and whether it was on credit or captured for a past day.
 *
 * @param sale a sale of the list
 * @returns such as `Cancelada · A crédito`
 */
export function daySaleStateText(sale: DaySale): string {
  return [daySaleStatusLabel(sale), ...(sale.onCredit ? ['A crédito'] : []), ...(sale.backdatedTo === null ? [] : ['Día atrasado'])].join(' · ');
}

/**
 * Says how a sale was paid: each way and its amount.
 *
 * @param sale a sale of the list
 * @returns such as `Efectivo $100.00 + Tarjeta $16.00`
 */
export function daySalePaymentsText(sale: DaySale): string {
  return sale.payments.map((payment) => `${DAY_SALE_METHOD_LABELS[payment.method]} ${pesosLabel(payment.amountCents)}`).join(' + ');
}

/**
 * Names what the list is about.
 *
 * @param list the list
 * @returns such as `Ventas del día 2026-11-10` or `Ventas de la caja abierta`
 */
export function daySalesTitle(list: DaySalesList): string {
  if (list.scope === 'shift') {
    return 'Ventas de mi turno';
  }
  return list.day === null ? 'Ventas de la caja abierta' : `Ventas del día ${list.day}`;
}

function itemsOf(sale: DaySale): number {
  return sale.lines.length;
}

/**
 * The list as one sheet of Excel: one row per sale, then the totals by way of payment.
 *
 * @param list the list the screen showed
 * @returns the sheet
 */
export function daySalesSheet(list: DaySalesList): Sheet {
  const rows: Cell[][] = [
    [heading(daySalesTitle(list))],
    [],
    [heading('Folio'), heading('Hora'), heading('Cajero'), heading('Cliente'), heading('Forma de pago'), heading('Artículos'), heading('Total'), heading('Devuelto'), heading('Estado'), heading('Cuenta en el total')],
  ];
  for (const sale of list.sales) {
    rows.push([
      sale.folio,
      MOMENT.format(new Date(sale.countedAt)),
      sale.cashierName ?? '',
      sale.customerName ?? '',
      daySalePaymentsText(sale),
      count(itemsOf(sale)),
      money(sale.totalCents),
      money(sale.refundedCents),
      daySaleStateText(sale),
      sale.counts ? 'Sí' : 'No',
    ]);
  }
  const { totals } = list;
  rows.push([], [heading('Forma de pago'), heading('Ventas'), heading('Devoluciones'), heading('Neto')]);
  for (const row of totals.byMethod) {
    rows.push([DAY_SALE_METHOD_LABELS[row.method], money(row.salesCents), money(row.refundsCents), money(row.netCents)]);
  }
  rows.push(
    [],
    ['Ventas que cuentan', count(totals.salesCount), money(totals.salesCents)],
    ['Ventas canceladas', count(totals.cancelledCount), money(totals.cancelledCents)],
    ['Devoluciones', count(totals.returnsCount), money(totals.returnsCents)],
    ['Venta neta (con IVA)', '', money(totals.netCents)],
  );
  return { name: 'Ventas del día', rows, widths: [12, 16, 16, 22, 34, 10, 14, 14, 26, 12], frozenRows: 3, fitToPageWidth: true };
}

/**
 * The list as a page of PDF, with the same rows and totals as the sheet.
 *
 * @param list the list the screen showed
 * @param businessName the name of the business for the title
 * @param generatedAt when the file was made, in ISO 8601 UTC
 * @returns the HTML
 */
export function daySalesHtml(list: DaySalesList, businessName: string, generatedAt: string): string {
  const { totals } = list;
  const saleRows = list.sales.map((sale) => [
    sale.folio,
    TIME.format(new Date(sale.countedAt)),
    sale.cashierName ?? '',
    sale.customerName ?? '',
    daySalePaymentsText(sale),
    String(itemsOf(sale)),
    pesosLabel(sale.totalCents),
    daySaleStateText(sale),
  ]);
  const methodRows = totals.byMethod
    .filter((row) => row.salesCents !== 0 || row.refundsCents !== 0)
    .map((row) => [DAY_SALE_METHOD_LABELS[row.method], pesosLabel(row.salesCents), pesosLabel(row.refundsCents), pesosLabel(row.netCents)]);
  const body = [
    `<h1>${escapeHtml(businessName)}</h1>`,
    `<p>${escapeHtml(daySalesTitle(list))} · generado el ${escapeHtml(MOMENT.format(new Date(generatedAt)))}</p>`,
    saleRows.length === 0
      ? '<p>No hay ventas cobradas.</p>'
      : table('Ventas', ['Folio', 'Hora', 'Cajero', 'Cliente', 'Forma de pago', 'Artículos', 'Total', 'Estado'], saleRows),
    table('Por forma de pago', ['Forma de pago', 'Ventas', 'Devoluciones', 'Neto'], methodRows),
    `<p>Ventas que cuentan: ${String(totals.salesCount)} por ${escapeHtml(pesosLabel(totals.salesCents))}. Canceladas (no cuentan): ${String(totals.cancelledCount)} por ${escapeHtml(
      pesosLabel(totals.cancelledCents),
    )}. Devoluciones: ${String(totals.returnsCount)} por ${escapeHtml(pesosLabel(totals.returnsCents))}. Venta neta: ${escapeHtml(pesosLabel(totals.netCents))}.</p>`,
  ];
  return pdfPage(daySalesTitle(list), body.join(''));
}

/**
 * Names the file the list is saved as.
 *
 * @param list the list
 * @param extension `xlsx` or `pdf`
 * @param today the local day, for the list of the open session
 * @returns such as `ventas-2026-11-10.xlsx`
 */
export function daySalesFileName(list: DaySalesList, extension: 'xlsx' | 'pdf', today: string): string {
  return `ventas-${list.day ?? `caja-${today}`}.${extension}`;
}
