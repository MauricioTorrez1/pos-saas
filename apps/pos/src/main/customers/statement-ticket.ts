import { formatCents } from '@pos-saas/money';

import { COLLECTED_METHOD_WORDS, type AccountStatement } from '../../shared/accounts';
import { ticketLineWidth, withCurrency, type TicketDesign } from '../../shared/register-tools';
import { fit, formatFolio, rule, twoColumns, type TicketPart } from '../checkout/ticket/ticket';

const DAY_FORMAT = new Intl.DateTimeFormat('es-MX', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'America/Mexico_City' });

const KIND_WORDS = { charge: 'Compra', payment: 'Abono', refund: 'Devolución' } as const;

/**
 * Lays out the statement of a customer on the ticket printer (F2-10): every charge, payment and refund with the balance
 * after it, then the balance by age. It is what the customer takes home, so it shows the folios and never a card number.
 *
 * @param statement the account of the customer, oldest entry first
 * @param businessName the name of the business when the design has none
 * @param design how the tickets of the owner look
 * @param printedAt when it is printed
 * @returns every line in order
 */
export function composeStatementTicket(statement: AccountStatement, businessName: string, design: TicketDesign, printedAt: Date): TicketPart[] {
  const width = ticketLineWidth(design);
  const centered = (text: string, bold = false): TicketPart => ({ text: fit(text, width), align: 'center', bold, big: false });
  const left = (text: string, bold = false): TicketPart => ({ text, align: 'left', bold, big: false });
  const money = (amountCents: number): string => withCurrency(formatCents(amountCents), design.currency);
  const name = design.businessName.trim() === '' ? businessName : design.businessName.trim();
  const parts: TicketPart[] = [centered(name, true), centered('ESTADO DE CUENTA', true), centered(DAY_FORMAT.format(printedAt))];
  parts.push(left(fit(`Cliente: ${statement.name}`, width)), left(rule(width)));
  for (const line of statement.lines) {
    const sign = line.kind === 'charge' ? '' : '-';
    const what = line.kind === 'charge' || line.kind === 'refund' ? (line.saleFolio === null ? '' : ` ${formatFolio(line.saleFolio)}`) : ` ${line.method === null ? '' : COLLECTED_METHOD_WORDS[line.method]}`;
    parts.push(left(twoColumns(`${DAY_FORMAT.format(new Date(line.occurredAt))} ${KIND_WORDS[line.kind]}`, `${sign}${money(line.amountCents)}`, width)));
    parts.push(left(twoColumns(fit(`  ${what.trim()}`, Math.max(width - 14, 1)), money(line.balanceCents), width)));
  }
  if (statement.lines.length === 0) {
    parts.push(centered('Sin movimientos'));
  }
  parts.push(left(rule(width)));
  parts.push(left(twoColumns('SALDO', money(statement.balanceCents), width), true));
  parts.push(left(twoColumns('Límite de crédito', money(statement.creditLimitCents), width)));
  parts.push(left(twoColumns('Disponible', money(statement.availableCents), width)));
  parts.push(left(rule(width)), centered('Saldo por antigüedad'));
  parts.push(left(twoColumns('0 a 30 días', money(statement.buckets.upTo30Cents), width)));
  parts.push(left(twoColumns('31 a 60 días', money(statement.buckets.upTo60Cents), width)));
  parts.push(left(twoColumns('61 a 90 días', money(statement.buckets.upTo90Cents), width)));
  parts.push(left(twoColumns('Más de 90 días', money(statement.buckets.over90Cents), width)));
  design.footerLines.filter((line) => line.trim() !== '').forEach((line) => parts.push(centered(line)));
  return parts;
}
