import { writeFileSync } from 'node:fs';
import type { StatementSync } from 'node:sqlite';

import type { UserSummary } from '../../shared/auth';
import type { CutDetail, ReviseCutRequest, ReviseCutResult } from '../../shared/cut-revision';
import {
  CUT_TICKET_CHANNELS,
  cutTicketView,
  isCutTicketSettings,
  type CutReport,
  type CutSummary,
  type CutTicketPreview,
  type CutTicketSettings,
  type PrintCutTicketResult,
  type SaveCutTicketPdfResult,
} from '../../shared/cut-ticket';
import { ticketLineWidth, type TicketDesign } from '../../shared/register-tools';
import type { AuditEntry } from '../audit/audit-log';
import { renderParts, type TicketPart } from '../checkout/ticket/ticket';
import { DeviceError } from '../hardware/device-error';
import type { PrinterProvider } from '../hardware/printer-provider';
import type { LocalStore } from '../local-store/local-store';
import type { AnswerSignedInWithUser } from '../missing/missing-items-ipc';
import type { CutReportReader } from './cut-report-reader';
import type { CutRevisions } from './cut-revisions';
import { composeCutTicket } from './cut-ticket';

const MAX_ID_LENGTH = 64;
const PRINTED_ACTION = 'cash_cut.ticket_printed';

/**
 * Remembers which cut tickets were printed, in the audit log, so a second print says «REIMPRESIÓN» and the owner sees who
 * printed each one.
 */
export class CutTicketPrintLog {
  readonly #tenantId: string;
  readonly #count: StatementSync;
  readonly #audit: { record(entry: AuditEntry): void };

  /**
   * @param store the open local database
   * @param tenantId the business
   * @param audit where each print is written
   */
  constructor(store: LocalStore, tenantId: string, audit: { record(entry: AuditEntry): void }) {
    this.#tenantId = tenantId;
    this.#audit = audit;
    this.#count = store.prepare('SELECT count(*) AS total FROM audit_log WHERE tenant_id = ? AND action = ? AND entity_id = ?');
  }

  /** @returns how many times the ticket of a cut was printed */
  timesPrinted(cutId: string): number {
    return (this.#count.get(this.#tenantId, PRINTED_ACTION, cutId) as unknown as { total: number }).total;
  }

  /**
   * Writes down a print.
   *
   * @param cutId the cut
   * @param user who printed it
   * @param isReprint whether it was printed before
   */
  record(cutId: string, user: UserSummary, isReprint: boolean): void {
    this.#audit.record({
      userId: user.id,
      action: PRINTED_ACTION,
      entity: 'cash_cut',
      entityId: cutId,
      detail: `${user.name} ${isReprint ? 'reimprimió' : 'imprimió'} el ticket del corte`,
    });
  }
}

/** What the cut ticket needs. */
export interface CutTicketServices {
  readonly reader: Pick<CutReportReader, 'read' | 'list'>;
  /** Corrects a cut or voids it and counts again (E1-78). */
  readonly revisions: Pick<CutRevisions, 'detail' | 'revise'>;
  readonly settings: {
    cutTicketSettings(): CutTicketSettings;
    saveCutTicketSettings(settings: CutTicketSettings): void;
    ticketDesign(): TicketDesign;
  };
  readonly printer: Pick<PrinterProvider, 'print'> & { isConfigured(): boolean };
  readonly printLog: Pick<CutTicketPrintLog, 'timesPrinted' | 'record'>;
  readonly businessName: () => string;
  readonly pickSavePath: (title: string, defaultName: string, filterName: string, extension: string) => Promise<string | null>;
  readonly renderPdf: (html: string) => Promise<Buffer>;
  readonly writeFile?: (path: string, bytes: Buffer) => void;
  readonly now?: () => Date;
}

function requireCutId(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_ID_LENGTH) {
    throw new TypeError('Expected the id of a cut');
  }
  return value;
}

function requireReviseRequest(value: unknown): ReviseCutRequest {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new TypeError('Expected a revision of a cut');
  }
  const { cutId, kind, cashCountedCents, counts, cardCountedCents, transferCountedCents, reason, ownerPin } = value as Record<string, unknown>;
  if (kind !== 'correction' && kind !== 'redo') {
    throw new TypeError('Expected a correction or a redo');
  }
  if (typeof reason !== 'string' || typeof cardCountedCents !== 'number' || typeof transferCountedCents !== 'number') {
    throw new TypeError('Expected the card and transfer totals and a reason');
  }
  if (ownerPin !== undefined && typeof ownerPin !== 'string') {
    throw new TypeError('Expected the PIN as text');
  }
  if (counts !== undefined && (typeof counts !== 'object' || counts === null || Array.isArray(counts))) {
    throw new TypeError('Expected the bills and coins keyed by their value');
  }
  if (cashCountedCents !== undefined && typeof cashCountedCents !== 'number') {
    throw new TypeError('Expected the cash total as a number');
  }
  return {
    cutId: requireCutId(cutId),
    kind,
    cardCountedCents,
    transferCountedCents,
    reason,
    ...(cashCountedCents === undefined ? {} : { cashCountedCents }),
    ...(counts === undefined ? {} : { counts: counts as Readonly<Record<number, number>> }),
    ...(ownerPin === undefined ? {} : { ownerPin }),
  };
}

function center(text: string, width: number): string {
  const length = [...text].length;
  return length >= width ? text : `${' '.repeat(Math.floor((width - length) / 2))}${text}`;
}

/**
 * Turns laid-out parts into the lines a person reads, centered where the printer centers them.
 *
 * @param parts the ticket
 * @param design the design that sets the width
 * @returns one text per line
 */
export function ticketLines(parts: readonly TicketPart[], design: TicketDesign): string[] {
  return parts.map((part) => (part.align === 'center' ? center(part.text, ticketLineWidth(design, part.big)) : part.text));
}

function escapeHtml(text: string): string {
  return text.replace(/&/gu, '&amp;').replace(/</gu, '&lt;').replace(/>/gu, '&gt;').replace(/"/gu, '&quot;');
}

/**
 * Writes the cut ticket as a page for the PDF: the lines as the printer prints them, in a strip as wide as the paper.
 *
 * @param lines the lines of the ticket
 * @param columns the letters of one line
 * @param title the title of the document
 * @returns a complete page that needs no network
 */
export function cutTicketHtml(lines: readonly string[], columns: number, title: string): string {
  return `<!DOCTYPE html><html lang="es"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title>
<style>body{margin:24px;font-family:Consolas,'Courier New',monospace;font-size:11pt}pre{width:${columns}ch;margin:0;padding:12px;border:1px dashed #999;white-space:pre}</style>
</head><body><pre>${lines.map(escapeHtml).join('\n')}</pre></body></html>`;
}

/**
 * Registers the channels of the cut ticket (E1-69, ADR 0099). Anyone signed in may list the cuts and print one; what the
 * ticket shows depends on who asks: cost and profit only for an owner, or for a cashier when the owner allowed it.
 *
 * @param answerSignedIn registers a channel that needs a person signed in
 * @param refuse builds the error for a person who may not do something
 * @param services the reader, the settings, the printer and the PDF
 */
export function registerCutTicketHandlers(answerSignedIn: AnswerSignedInWithUser, refuse: (message: string) => Error, services: CutTicketServices): void {
  const { reader, settings, printer, printLog, businessName } = services;
  const now = services.now ?? ((): Date => new Date());

  const compose = (report: CutReport, user: UserSummary, isReprint: boolean): { parts: TicketPart[]; design: TicketDesign; view: ReturnType<typeof cutTicketView> } => {
    const design = settings.ticketDesign();
    const view = cutTicketView(settings.cutTicketSettings(), user.role === 'owner');
    const parts = composeCutTicket(report, design, { businessName: businessName(), ...view, isReprint, printedAt: now().toISOString() });
    return { parts, design, view };
  };

  answerSignedIn(CUT_TICKET_CHANNELS.getSettings, (): CutTicketSettings => settings.cutTicketSettings());
  answerSignedIn(CUT_TICKET_CHANNELS.saveSettings, (value, user): void => {
    if (user.role !== 'owner') {
      throw refuse('Only the owner can change how the cut ticket prints');
    }
    if (!isCutTicketSettings(value)) {
      throw new TypeError('Expected a print policy, a version and whether a cashier sees the profit');
    }
    settings.saveCutTicketSettings({ printPolicy: value.printPolicy, version: value.version, cashierSeesProfit: value.cashierSeesProfit });
  });
  answerSignedIn(CUT_TICKET_CHANNELS.listCuts, (): CutSummary[] => reader.list());
  answerSignedIn(CUT_TICKET_CHANNELS.detail, (value): CutDetail | null => services.revisions.detail(requireCutId(value)));
  answerSignedIn(CUT_TICKET_CHANNELS.revise, (value, user): ReviseCutResult => services.revisions.revise(requireReviseRequest(value), user));
  answerSignedIn(CUT_TICKET_CHANNELS.preview, (value, user): CutTicketPreview | null => {
    const report = reader.read(requireCutId(value));
    if (report === null) {
      return null;
    }
    const { parts, design, view } = compose(report, user, printLog.timesPrinted(report.cutId) > 0);
    return { lines: ticketLines(parts, design), columns: ticketLineWidth(design), ...view };
  });
  answerSignedIn(CUT_TICKET_CHANNELS.print, async (value, user): Promise<PrintCutTicketResult> => {
    const report = reader.read(requireCutId(value));
    if (report === null) {
      return { status: 'not_found' };
    }
    if (!printer.isConfigured()) {
      return { status: 'no_printer' };
    }
    const isReprint = printLog.timesPrinted(report.cutId) > 0;
    const { parts, design } = compose(report, user, isReprint);
    try {
      // One copy: the copies of the design are for the customer's ticket.
      await printer.print(renderParts(() => parts, design, 1));
      printLog.record(report.cutId, user, isReprint);
      return { status: 'printed' };
    } catch (error) {
      return { status: 'failed', message: error instanceof DeviceError ? error.message : String(error) };
    }
  });
  answerSignedIn(CUT_TICKET_CHANNELS.savePdf, async (value, user): Promise<SaveCutTicketPdfResult> => {
    const report = reader.read(requireCutId(value));
    if (report === null) {
      return { status: 'not_found' };
    }
    const path = await services.pickSavePath('Guardar el ticket del corte', `corte-${report.folio}-${report.businessDay}.pdf`, 'Documento PDF', 'pdf');
    if (path === null) {
      return { status: 'cancelled' };
    }
    try {
      const { parts, design } = compose(report, user, false);
      const bytes = await services.renderPdf(cutTicketHtml(ticketLines(parts, design), ticketLineWidth(design), `Corte ${report.folio}`));
      (services.writeFile ?? writeFileSync)(path, bytes);
      return { status: 'saved', path };
    } catch (error) {
      return { status: 'failed', message: error instanceof Error ? error.message : String(error) };
    }
  });
}
