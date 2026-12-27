import { EscPosBuilder } from '../checkout/ticket/escpos';

/** What a kitchen ticket says: no prices, only what to prepare and for which table (ADR 0158). */
export interface KitchenTicketContent {
  readonly kind: 'order' | 'void';
  readonly stationName: string;
  /** Consecutive per day across the register. */
  readonly number: number;
  readonly tableName: string;
  readonly covers: number;
  readonly waiterName: string;
  /** When it was made, in ISO 8601. */
  readonly createdAt: string;
  readonly lines: readonly KitchenTicketLine[];
  /** Why the lines were cancelled, for a void ticket. */
  readonly reason?: string;
}

export interface KitchenTicketLine {
  /** Such as «2» or «1.500 kg»; pieces without decimals. */
  readonly quantity: string;
  readonly productName: string;
  readonly options: readonly string[];
  readonly note: string | null;
}

/** Characters per line of an 80 mm printer in font A at double size: the kitchen reads it from a distance. */
const WIDE_COLUMNS = 24;

/**
 * Formats a kitchen ticket for an ESC/POS printer: big text, the table on top, each dish with its options and note.
 *
 * @param ticket what to print
 * @returns the bytes of one job
 */
export function kitchenTicketBytes(ticket: KitchenTicketContent): Uint8Array {
  const builder = new EscPosBuilder().initialize().align('center').bold(true).doubleSize(true);
  builder.line(ticket.kind === 'void' ? '*** CANCELACION ***' : ticket.stationName.toUpperCase().slice(0, WIDE_COLUMNS));
  builder.line(`MESA ${ticket.tableName}`.slice(0, WIDE_COLUMNS));
  builder.doubleSize(false).bold(false);
  builder.line(`Comanda ${ticket.number} - ${ticket.covers} pers. - ${timeOf(ticket.createdAt)}`);
  builder.line(`Mesero: ${ticket.waiterName}`);
  builder.align('left').line('-'.repeat(42));
  for (const line of ticket.lines) {
    builder.bold(true).doubleSize(true).line(`${line.quantity} ${line.productName}`.slice(0, WIDE_COLUMNS * 2));
    builder.doubleSize(false).bold(false);
    for (const option of line.options) {
      builder.line(`   + ${option}`);
    }
    if (line.note !== null) {
      builder.line(`   ** ${line.note}`);
    }
  }
  if (ticket.reason !== undefined) {
    builder.line('-'.repeat(42)).line(`Motivo: ${ticket.reason}`);
  }
  return builder.feed(4).cut().toBytes();
}

function timeOf(iso: string): string {
  return new Date(iso).toLocaleTimeString('es-MX', { hour: '2-digit', minute: '2-digit', timeZone: 'America/Mexico_City' });
}
