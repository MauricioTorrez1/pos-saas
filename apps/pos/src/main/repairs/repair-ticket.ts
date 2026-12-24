import { formatCents } from '@pos-saas/money';

import { quantityText } from '../../shared/dashboard-format';
import { partTotals, REPAIR_STATUS_LABELS, type RepairDelivery, type RepairOrder, type RepairPaymentMethod } from '../../shared/repairs';
import { ticketLineWidth, withCurrency, type TicketDesign } from '../../shared/register-tools';
import { fit, rule, twoColumns, type TicketPart } from '../checkout/ticket/ticket';

const MOMENT_FORMAT = new Intl.DateTimeFormat('es-MX', { dateStyle: 'medium', timeStyle: 'short' });
const DAY_FORMAT = new Intl.DateTimeFormat('es-MX', { dateStyle: 'medium' });

const PAYMENT_LABELS: Readonly<Record<RepairPaymentMethod, string>> = { cash: 'Efectivo', card_manual: 'Tarjeta', transfer: 'Transferencia' };

/** Printed at the foot of every receipt, so the customer keeps it. */
export const REPAIR_RECEIPT_FOOT = ['Conserve este comprobante', 'para recoger su equipo.'] as const;

/** Printed at the foot of a delivery with warranty (F2-23). */
export const REPAIR_WARRANTY_FOOT = ['Presente este comprobante', 'para hacer válida la garantía.'] as const;

/**
 * Lays out the receipt of a repair order as the ticket printer prints it, with the design of the owner: the same paper,
 * font and letters as a sale ticket, under the heading «ORDEN DE REPARACIÓN» and with the folio in big letters (ADR 0132).
 *
 * @param order the order, whole
 * @param businessName the name printed at the top when the design has none
 * @param design how the ticket looks
 * @param isReprint whether it was printed before
 * @returns every line in order
 */
export function composeRepairTicket(order: RepairOrder, businessName: string, design: TicketDesign, isReprint: boolean): TicketPart[] {
  const width = ticketLineWidth(design);
  const centered = (text: string, bold = false): TicketPart => ({ text: fit(text, width), align: 'center', bold, big: false });
  const left = (text: string): TicketPart => ({ text, align: 'left', bold: false, big: false });
  const money = (amountCents: number): string => withCurrency(formatCents(amountCents), design.currency);
  const labelled = (label: string, value: string): TicketPart[] => wrap(`${label}: ${value}`, width).map(left);
  const name = design.businessName.trim() === '' ? businessName : design.businessName.trim();
  const parts: TicketPart[] = [centered(name, true)];
  design.headerLines.filter((line) => line.trim() !== '').forEach((line) => parts.push(centered(line)));
  parts.push(
    centered(order.warrantyOf === null ? 'ORDEN DE REPARACIÓN' : 'RECLAMO DE GARANTÍA', true),
    { text: fit(order.folio, ticketLineWidth(design, true)), align: 'center', bold: true, big: true },
    centered(MOMENT_FORMAT.format(new Date(order.receivedAt))),
  );
  if (isReprint) {
    parts.push(centered('REIMPRESIÓN'), centered(`Estado: ${REPAIR_STATUS_LABELS[order.status]}`));
  }
  parts.push(left(rule(width)));
  if (order.warrantyOf !== null) {
    parts.push(...labelled('Garantía de', order.warrantyOf.folio));
  }
  parts.push(...labelled('Cliente', order.customerName), ...labelled('Teléfono', order.customerPhone));
  parts.push(left(rule(width)));
  parts.push(...labelled('Equipo', order.device));
  if (order.serialNumber !== null) {
    parts.push(...labelled('Serie', order.serialNumber));
  }
  if (order.accessories !== null) {
    parts.push(...labelled('Deja', order.accessories));
  }
  parts.push(...labelled('Falla', order.reportedFault));
  if (order.condition !== null) {
    parts.push(...labelled('Llega con', order.condition));
  }
  parts.push(left(rule(width)));
  parts.push(left(twoColumns('Presupuesto', order.estimateCents === null ? 'Por definir' : money(order.estimateCents), width)));
  parts.push(left(twoColumns('Anticipo', money(order.depositCents), width)));
  parts.push(left(rule(width)));
  parts.push(...labelled('Recibió', order.receivedByName));
  REPAIR_RECEIPT_FOOT.forEach((text) => parts.push(centered(text)));
  return parts;
}

/**
 * Lays out the receipt of a delivered repair (F2-23, ADR 0135): the folio, the device, the spare parts it took, what it cost,
 * the deposit taken off, what was charged, and the last day of the warranty.
 *
 * @param order the order, delivered
 * @param delivery how it was handed over
 * @param businessName the name printed at the top when the design has none
 * @param design how the ticket looks
 * @param isReprint whether it was printed before
 * @returns every line in order
 */
export function composeRepairDeliveryTicket(order: RepairOrder, delivery: RepairDelivery, businessName: string, design: TicketDesign, isReprint: boolean): TicketPart[] {
  const width = ticketLineWidth(design);
  const centered = (text: string, bold = false): TicketPart => ({ text: fit(text, width), align: 'center', bold, big: false });
  const left = (text: string, bold = false): TicketPart => ({ text, align: 'left', bold, big: false });
  const money = (amountCents: number): string => withCurrency(formatCents(amountCents), design.currency);
  const labelled = (label: string, value: string): TicketPart[] => wrap(`${label}: ${value}`, width).map((line) => left(line));
  const name = design.businessName.trim() === '' ? businessName : design.businessName.trim();
  const parts: TicketPart[] = [centered(name, true)];
  design.headerLines.filter((line) => line.trim() !== '').forEach((line) => parts.push(centered(line)));
  parts.push(
    centered('ENTREGA DE REPARACIÓN', true),
    { text: fit(order.folio, ticketLineWidth(design, true)), align: 'center', bold: true, big: true },
    centered(MOMENT_FORMAT.format(new Date(delivery.deliveredAt))),
  );
  if (isReprint) {
    parts.push(centered('REIMPRESIÓN'));
  }
  parts.push(left(rule(width)));
  if (order.warrantyOf !== null) {
    parts.push(...labelled('Garantía de', order.warrantyOf.folio));
  }
  parts.push(...labelled('Cliente', order.customerName), ...labelled('Equipo', order.device));
  const used = partTotals(order.parts);
  if (used.length > 0) {
    parts.push(left(rule(width)), left('Refacciones'));
    used.forEach((part) => parts.push(...wrap(`${quantityText(part.quantityMilli, part.unit)} ${part.productName}`, width).map((line) => left(line))));
  }
  parts.push(left(rule(width)));
  parts.push(left(twoColumns('Total', money(delivery.totalCents), width)));
  parts.push(left(twoColumns('Anticipo', `-${money(delivery.depositCents)}`, width)));
  parts.push(left(twoColumns(order.warrantyOf === null ? 'Cobrado' : 'Cobrado (garantía)', money(delivery.balanceCents), width), true));
  // How it was paid, and the local folio of a card so the voucher and the receipt share it (F2-23b, ADR 0138).
  for (const payment of delivery.payments) {
    parts.push(left(twoColumns(`  ${PAYMENT_LABELS[payment.method]}`, money(payment.amountCents), width)));
    if (payment.localFolio !== null) {
      parts.push(left(`  Folio local ${payment.localFolio}`));
    }
  }
  parts.push(left(rule(width)));
  if (delivery.warrantyUntil === null) {
    parts.push(left('Sin garantía'));
  } else {
    parts.push(...labelled(`Garantía ${String(delivery.warrantyDays)} días, hasta`, DAY_FORMAT.format(dayAtNoon(delivery.warrantyUntil))));
  }
  parts.push(...labelled('Entregó', delivery.deliveredByName));
  if (delivery.warrantyUntil !== null) {
    REPAIR_WARRANTY_FOOT.forEach((text) => parts.push(centered(text)));
  }
  return parts;
}

/** Reads `YYYY-MM-DD` as noon of that local day, so no time zone moves it to the day before. */
function dayAtNoon(day: string): Date {
  const [year, month, date] = day.split('-').map(Number) as [number, number, number];
  return new Date(year, month - 1, date, 12);
}

/** Breaks a long text into lines of the paper, between words when it can. */
function wrap(text: string, width: number): string[] {
  const lines: string[] = [];
  let current = '';
  for (const word of text.split(/\s+/u)) {
    const candidate = current === '' ? word : `${current} ${word}`;
    if ([...candidate].length <= width) {
      current = candidate;
      continue;
    }
    if (current !== '') {
      lines.push(current);
    }
    current = word;
    while ([...current].length > width) {
      lines.push([...current].slice(0, width).join(''));
      current = [...current].slice(width).join('');
    }
  }
  if (current !== '') {
    lines.push(current);
  }
  return lines;
}
