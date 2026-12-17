import { formatCents } from '@pos-saas/money';

import { captureDayLabel } from '../../shared/capture-day';
import type { CountAndAmount, CutReport } from '../../shared/cut-ticket';
import { ticketLineWidth, withCurrency, type TicketDesign } from '../../shared/register-tools';
import { fit, formatQuantity, rule, twoColumns, type TicketPart } from '../checkout/ticket/ticket';

const MOMENT_FORMAT = new Intl.DateTimeFormat('es-MX', { dateStyle: 'medium', timeStyle: 'short' });
const SESSION_ID_SHOWN = 8;
const BASIS_POINTS_PER_PERCENT = 100;
const SIGNATURE_GAP_LINES = 2;
/** The line under the title of a cut that was revised (E1-78, ADR 0112). */
const REVISION_TITLES = { correction: 'CORREGIDO', redo: 'ANULADO Y REHECHO' } as const;

/** How a cut ticket is laid out besides the owner's design. */
export interface CutTicketOptions {
  /** The name printed at the top when the design has none. */
  readonly businessName: string;
  /** The full ticket adds the indicators and the top products. */
  readonly isFull: boolean;
  /** Cost, profit and margin; only on the full ticket. */
  readonly showsProfit: boolean;
  readonly isReprint: boolean;
  /** When the ticket is printed, in ISO 8601. */
  readonly printedAt: string;
  /** Writes a moment; tests pass one that does not depend on the time zone. */
  readonly formatMoment?: (iso: string) => string;
}

/** @returns a margin in basis points as the ticket prints it, such as `34.56 %` */
export function formatMargin(marginBp: number): string {
  const magnitude = Math.abs(marginBp);
  const remainder = magnitude % BASIS_POINTS_PER_PERCENT;
  const whole = (magnitude - remainder) / BASIS_POINTS_PER_PERCENT;
  return `${marginBp < 0 ? '-' : ''}${whole}.${String(remainder).padStart(2, '0')} %`;
}

/** Breaks a long text into lines of the paper, between words when it can. */
function wrap(text: string, width: number): string[] {
  const lines: string[] = [];
  let current = '';
  for (const word of text.split(/\s+/u).filter((piece) => piece !== '')) {
    const candidate = current === '' ? word : `${current} ${word}`;
    if ([...candidate].length <= width) {
      current = candidate;
      continue;
    }
    if (current !== '') {
      lines.push(current);
    }
    current = fit(word, width);
  }
  if (current !== '') {
    lines.push(current);
  }
  return lines;
}

/**
 * Lays out the ticket of a cash cut (E1-69, ADR 0099) with the owner's design: the same paper, font and letters as a sale
 * ticket. The short ticket has the count, the cash, the other ways of payment, the sales and the cancellations; the full
 * one adds the indicators, the top products and, for whoever may see them, cost, profit and margin.
 *
 * @param report every figure of the cut
 * @param design how the tickets of the store look
 * @param options the version, whether it is a reprint, and when it is printed
 * @returns every line in order, from the name of the business to the signatures
 */
export function composeCutTicket(report: CutReport, design: TicketDesign, options: CutTicketOptions): TicketPart[] {
  const width = ticketLineWidth(design);
  const moment = options.formatMoment ?? ((iso: string): string => MOMENT_FORMAT.format(new Date(iso)));
  const money = (amountCents: number): string =>
    amountCents < 0 ? `-${withCurrency(formatCents(-amountCents), design.currency)}` : withCurrency(formatCents(amountCents), design.currency);
  const centered = (text: string, bold = false): TicketPart => ({ text: fit(text, width), align: 'center', bold, big: false });
  const left = (text: string, bold = false): TicketPart => ({ text: fit(text, width), align: 'left', bold, big: false });
  const row = (label: string, amountCents: number, bold = false): TicketPart => left(twoColumns(label, money(amountCents), width), bold);
  const textRow = (label: string, value: string): TicketPart => left(twoColumns(label, value, width));
  const counted = (label: string, value: CountAndAmount, sign = ''): TicketPart => row(`${sign}${label} (${value.count})`, value.amountCents);
  const heading = (text: string): TicketPart[] => [left(rule(width)), left(text, true)];
  const name = design.businessName.trim() === '' ? options.businessName : design.businessName.trim();
  const { cash, sales, exceptions } = report;

  const parts: TicketPart[] = [centered(name, true)];
  design.headerLines.filter((line) => line.trim() !== '').forEach((line) => parts.push(centered(line)));
  parts.push(centered(report.isSupplementary ? 'CORTE SUPLEMENTARIO' : 'CORTE DE CAJA', true), centered(`Caja ${report.registerCode} · ${report.folio}`));
  if (report.revision !== null) {
    parts.push(centered(REVISION_TITLES[report.revision.kind], true));
  }
  if (options.isReprint) {
    parts.push(centered('REIMPRESIÓN'));
  }
  parts.push(left(rule(width)));
  wrap(`Día: ${captureDayLabel(report.businessDay)}`, width).forEach((text) => parts.push(left(text)));
  parts.push(
    left(`Abrió: ${report.openedBy}`),
    left(`  ${moment(report.openedAt)}`),
    left(`Cerró: ${report.cutBy}`),
    left(`  ${moment(report.cutAt)}`),
    left(`Sesión: ${report.sessionId.slice(0, SESSION_ID_SHOWN)}`),
  );

  parts.push(...heading('CONTEO DEL EFECTIVO'));
  if (report.denominations.length === 0) {
    parts.push(left('Sin desglose de billetes'));
  }
  for (const line of report.denominations) {
    parts.push(row(`${line.count} x ${money(line.valueCents).replace(/\.00(?= |$)/u, '')}`, line.amountCents));
  }
  parts.push(row('Total contado', report.counted.cashCents, true));

  parts.push(
    ...heading('EFECTIVO EN CAJA'),
    row('Fondo inicial', cash.openingFloatCents),
    row('+ Ventas', cash.salesCents),
    row('+ Abonos a cuentas', cash.accountPaymentsCents),
    row('+ Abonos apartados', cash.layawayPaymentsCents),
    counted('Entradas', cash.entries, '+ '),
    counted('Retiros', cash.withdrawals, '- '),
    counted('Proveedores', cash.supplierPayments, '- '),
    counted('Gastos', cash.expenses, '- '),
    row('- Devoluciones', cash.saleRefundsCents),
    row('- Devol. apartados', cash.layawayRefundsCents),
    row('= Esperado', report.expected.cashCents, true),
    row('Contado', report.counted.cashCents),
    differenceRow(report.counted.cashCents - report.expected.cashCents),
  );

  parts.push(
    ...heading('TARJETA Y TRANSFERENCIA'),
    row('Tarjeta esperado', report.expected.cardCents),
    row('Tarjeta contado', report.counted.cardCents),
    differenceRow(report.counted.cardCents - report.expected.cardCents),
    row('Transf. esperado', report.expected.transferCents),
    row('Transf. contado', report.counted.transferCents),
    differenceRow(report.counted.transferCents - report.expected.transferCents),
  );
  if (report.reason !== null) {
    wrap(`Motivo: ${report.reason}`, width).forEach((text) => parts.push(left(text)));
  }

  if (report.revision !== null) {
    const { revision } = report;
    parts.push(...heading(revision.kind === 'redo' ? 'CORTE ANULADO Y REHECHO' : 'CORRECCIÓN DEL CORTE'));
    parts.push(left(`Por: ${revision.revisedBy}`), left(`  ${moment(revision.revisedAt)}`));
    wrap(`Motivo: ${revision.reason}`, width).forEach((text) => parts.push(left(text)));
    parts.push(
      left('Conteo original:'),
      row('  Efectivo', revision.originalCounted.cashCents),
      row('  Tarjeta', revision.originalCounted.cardCents),
      row('  Transferencia', revision.originalCounted.transferCents),
    );
  }

  if (report.amends !== null) {
    const { amends } = report;
    parts.push(...heading('DÍA COMPLETO'));
    wrap(`Complementa el corte de ${amends.cutBy} del ${moment(amends.cutAt)}, que no cambia.`, width).forEach((text) => parts.push(left(text)));
    parts.push(
      row('Efectivo esperado', amends.combinedExpected.cashCents),
      row('Efectivo contado', amends.combinedCounted.cashCents),
      differenceRow(amends.combinedCounted.cashCents - amends.combinedExpected.cashCents),
      row('Tarjeta esperado', amends.combinedExpected.cardCents),
      row('Tarjeta contado', amends.combinedCounted.cardCents),
      row('Transf. esperado', amends.combinedExpected.transferCents),
      row('Transf. contado', amends.combinedCounted.transferCents),
    );
  }

  parts.push(
    ...heading('VENTAS POR FORMA DE PAGO'),
    row('Efectivo', sales.byMethod.cashCents),
    row('Tarjeta', sales.byMethod.cardCents),
    row('Transferencia', sales.byMethod.transferCents),
    row('Crédito', sales.byMethod.creditCents),
    row('Apartados entregados', sales.byMethod.layawayCents),
  );

  parts.push(
    ...heading('VENTAS'),
    textRow('Tickets', String(sales.salesCount)),
    row('Brutas con IVA', sales.grossCents),
    row('Brutas sin IVA', sales.grossSubtotalCents),
    row('IVA bruto', sales.grossTaxCents),
    row(`- Devoluciones (${sales.returns.count})`, sales.returns.amountCents),
    row('Netas con IVA', sales.netCents, true),
    row('Netas sin IVA', sales.netSubtotalCents),
    row('IVA neto', sales.netTaxCents),
  );

  parts.push(
    ...heading('CANCELACIONES Y CAMBIOS'),
    counted('Ventas canceladas', exceptions.cancelledSales),
    counted('Sin cobrar', exceptions.unpaidCancelled),
    counted('Abandonadas', exceptions.droppedSales),
    counted('Cambios de precio', exceptions.priceOverrides),
    counted('Varios', exceptions.miscLines),
  );

  if (options.isFull) {
    parts.push(
      ...heading('INDICADORES'),
      row('Ticket promedio', sales.averageTicketCents),
      row('Venta mayor', sales.largestSaleCents),
      textRow('Partidas', String(sales.lineCount)),
      textRow('Piezas', formatQuantity({ milli: sales.piecesMilli, unit: 'piece' }).replace(' pza', '')),
    );
    if (sales.firstFolio !== null && sales.lastFolio !== null) {
      parts.push(textRow('Primer folio', sales.firstFolio), textRow('Último folio', sales.lastFolio));
    }
    parts.push(
      row('Vendido a crédito', report.credit.soldCents),
      row('Cobrado en cuentas', report.credit.collectedCents),
      row('Abonos a apartados', report.layaways.paidCents),
      row('Apartados devueltos', report.layaways.refundedCents),
    );
    if (options.showsProfit) {
      const { profit } = report;
      parts.push(
        ...heading('UTILIDAD'),
        row('Costo vendido c/IVA', profit.costOfGoodsWithVatCents),
        row('  sin IVA', profit.costOfGoodsCents),
        row('Utilidad bruta c/IVA', profit.grossProfitWithVatCents, true),
        row('  sin IVA', profit.grossProfitCents),
        textRow('Margen', profit.marginBp === null ? '—' : formatMargin(profit.marginBp)),
      );
      if (profit.productsWithoutCost > 0) {
        wrap(`${profit.productsWithoutCost} producto(s) sin costo no cuentan en la utilidad.`, width).forEach((text) => parts.push(left(text)));
      }
    }
    if (report.topProducts.length > 0) {
      parts.push(...heading('MÁS VENDIDOS'));
      report.topProducts.forEach((product, index) => {
        parts.push(row(`${index + 1}. ${product.name}`, product.amountCents), left(`   ${formatQuantity({ milli: product.quantityMilli, unit: product.unit })}`));
      });
    }
  }

  parts.push(left(rule(width)));
  for (const signer of [`Cajero: ${report.cutBy}`, 'Revisó: dueño o encargado']) {
    for (let gap = 0; gap < SIGNATURE_GAP_LINES; gap += 1) {
      parts.push(left(''));
    }
    parts.push(centered('_'.repeat(Math.min(width, 28))), centered(signer));
  }
  parts.push(left(''), centered(`Impreso ${moment(options.printedAt)}`));
  return parts;

  function differenceRow(differenceCents: number): TicketPart {
    if (differenceCents === 0) {
      return textRow('Diferencia', 'CUADRA');
    }
    return row(differenceCents > 0 ? 'SOBRANTE' : 'FALTANTE', Math.abs(differenceCents), true);
  }
}
