import { writeFileSync } from 'node:fs';

import type { UserSummary } from '../../shared/auth';
import type { ExportFormat, ExportResult } from '../../shared/dashboard-api';
import { DAY_SALES_CHANNELS, type DaySalesRequest, type DaySalesResult } from '../../shared/day-sales';
import { buildWorkbook } from '../export/xlsx';
import { daySalesFileName, daySalesHtml, daySalesSheet } from './day-sales-export';
import type { DaySalesService } from './day-sales-service';
import type { ExporterDependencies } from './dashboard-exporter';
import { parseExportFormat } from './dashboard-request';
import { localDayOf } from './period';

type AnswerSignedIn = <Result>(channel: string, respond: (argument: unknown, user: UserSummary) => Result) => void;

const DAY_TEXT = /^\d{4}-\d{2}-\d{2}$/u;
const MAX_PIN_LENGTH = 32;

/**
 * Checks a request for «Ventas del día» that came over the bridge. The service checks that the day exists.
 *
 * @param value what the screen sent
 * @returns the request, with only the fields it knows
 * @throws TypeError if a field is missing or has the wrong shape
 */
export function parseDaySalesRequest(value: unknown): DaySalesRequest {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new TypeError('Expected a request for the sales of the day');
  }
  const { scope, ownerPin } = value as Record<string, unknown>;
  if (ownerPin !== undefined && (typeof ownerPin !== 'string' || ownerPin.length > MAX_PIN_LENGTH)) {
    throw new TypeError('Expected the PIN as text');
  }
  const pin = ownerPin === undefined ? {} : { ownerPin };
  const kind = (scope as { kind?: unknown } | null)?.kind;
  if (kind === 'session') {
    return { scope: { kind: 'session' }, ...pin };
  }
  const day = (scope as { day?: unknown } | null)?.day;
  if (kind !== 'day' || typeof day !== 'string' || !DAY_TEXT.test(day)) {
    throw new TypeError('Expected a day as YYYY-MM-DD or the open session');
  }
  return { scope: { kind: 'day', day }, ...pin };
}

/**
 * Saves the list as Excel or PDF with the same permissions as the screen: the file never has more than the screen had.
 */
export class DaySalesExporter {
  readonly #service: Pick<DaySalesService, 'list'>;
  readonly #dependencies: ExporterDependencies;
  readonly #now: () => Date;

  /**
   * @param service where the list comes from
   * @param dependencies the native windows, the printer of PDFs and the name of the business
   * @param now the clock
   */
  constructor(service: Pick<DaySalesService, 'list'>, dependencies: ExporterDependencies, now: () => Date = () => new Date()) {
    this.#service = service;
    this.#dependencies = dependencies;
    this.#now = now;
  }

  /**
   * Builds the file of the list and saves it where the person chooses.
   *
   * @param request the day or the open session, as the screen asked for it
   * @param format `xlsx` or `pdf`
   * @param user who is signed in
   * @returns where it was saved, or why not
   */
  async export(request: DaySalesRequest, format: ExportFormat, user: UserSummary): Promise<ExportResult> {
    const result = this.#service.list(request, user);
    if (result.status !== 'ok') {
      return result;
    }
    const { list } = result;
    const isExcel = format === 'xlsx';
    const generatedAt = this.#now();
    const path = await this.#dependencies.pickSavePath(
      isExcel ? 'Guardar las ventas en Excel' : 'Guardar las ventas en PDF',
      daySalesFileName(list, format, localDayOf(generatedAt.getTime())),
      isExcel ? 'Libro de Excel' : 'Documento PDF',
      format,
    );
    if (path === null) {
      return { status: 'cancelled' };
    }
    try {
      const bytes = isExcel ? buildWorkbook([daySalesSheet(list)]) : await this.#dependencies.renderPdf(daySalesHtml(list, this.#dependencies.businessName(), generatedAt.toISOString()));
      (this.#dependencies.writeFile ?? writeFileSync)(path, bytes);
      return { status: 'saved', path };
    } catch {
      return { status: 'failed', message: 'No se pudo guardar el archivo. Revisa que la carpeta exista y que el archivo no esté abierto en otro programa.' };
    }
  }
}

/**
 * Answers the screen for «Ventas del día». Any signed-in person may ask: the service gives a cashier only their shift.
 *
 * @param answerSignedIn registers a channel for a signed-in person
 * @param service where the list comes from
 * @param exporter saves the list as a file
 */
export function registerDaySalesHandlers(answerSignedIn: AnswerSignedIn, service: DaySalesService, exporter: DaySalesExporter): void {
  answerSignedIn(DAY_SALES_CHANNELS.getDaySales, (value, user): DaySalesResult => service.list(parseDaySalesRequest(value), user));
  answerSignedIn(DAY_SALES_CHANNELS.exportDaySales, (value, user): Promise<ExportResult> => {
    const format = parseExportFormat((value as { format?: unknown } | null)?.format);
    return exporter.export(parseDaySalesRequest((value as { request?: unknown } | null)?.request), format, user);
  });
}
