'use client';

import { startTransition, useActionState, useState, useTransition, type ChangeEvent } from 'react';
import { EMPTY_IMPORT, type ImportState, type WorkbookInspection } from '@/lib/catalog/action-state';
import { decodeCsv, rowErrorsCsv } from '@/lib/catalog/csv-file';
import type { WorkbookColumns, WorkbookSheet } from '@/lib/catalog/types';
import { MAX_WORKBOOK_BYTES, columnsProblem, initialSheet, isWorkbook } from '@/lib/catalog/workbook';
import { ImportReportView } from './import-report';
import { WorkbookMapping } from './workbook-mapping';

interface ImportPanelProps {
  action: (previous: ImportState, data: FormData) => Promise<ImportState>;
  inspect: (data: FormData) => Promise<WorkbookInspection>;
}

/** A CSV keeps its text; a workbook keeps its bytes and, once the core read it, its sheets. */
type ChosenFile =
  | { kind: 'csv'; name: string; text: string }
  | { kind: 'workbook'; name: string; file: File; sheets: WorkbookSheet[] };

/**
 * Loads a CSV file or a sheet of an Excel workbook in two steps: check it (`dryRun`), read the report, then load it.
 * A workbook first shows its sheets so the owner picks one and says which column is which. The file is kept in
 * memory between the steps, so the owner does not pick it twice.
 */
export function ImportPanel({ action, inspect }: ImportPanelProps) {
  const [state, formAction, pending] = useActionState(action, EMPTY_IMPORT);
  const [reading, startReading] = useTransition();
  const [file, setFile] = useState<ChosenFile | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [sheetIndex, setSheetIndex] = useState(-1);
  const [columns, setColumns] = useState<WorkbookColumns>({});
  // What the last check was made with: loading is offered only for exactly that sheet and those columns.
  const [checkedWith, setCheckedWith] = useState<string | null>(null);

  function pickSheet(sheets: WorkbookSheet[], index: number) {
    setSheetIndex(index);
    setColumns(index >= 0 ? { ...sheets[index]?.suggested } : {});
  }

  async function choose(event: ChangeEvent<HTMLInputElement>) {
    const chosen = event.target.files?.[0];
    setReadError(null);
    setFile(null);
    setCheckedWith(null);
    pickSheet([], -1);
    if (!chosen) {
      return;
    }
    const bytes = new Uint8Array(await chosen.arrayBuffer());
    if (isWorkbook(bytes)) {
      readWorkbook(chosen);
      return;
    }
    try {
      setFile({ kind: 'csv', name: chosen.name, text: decodeCsv(bytes) });
    } catch {
      setReadError('No se pudo leer el archivo. Guárdalo de nuevo como CSV o como libro de Excel (.xlsx) e inténtalo otra vez.');
    }
  }

  function readWorkbook(chosen: File) {
    if (chosen.size > MAX_WORKBOOK_BYTES) {
      setReadError('El archivo pesa más de 5 MB. Divídelo en partes.');
      return;
    }
    const data = new FormData();
    data.set('workbook', chosen);
    startReading(async () => {
      const inspection = await inspect(data);
      if (inspection.error) {
        setReadError(inspection.error);
        return;
      }
      setFile({ kind: 'workbook', name: chosen.name, file: chosen, sheets: inspection.sheets });
      pickSheet(inspection.sheets, initialSheet(inspection.sheets));
    });
  }

  const sheet = file?.kind === 'workbook' ? file.sheets[sheetIndex] : undefined;
  const problem = file?.kind === 'workbook' ? (sheet ? columnsProblem(columns) : 'Elige la hoja con tus productos.') : null;
  const choice = file?.kind === 'workbook' ? JSON.stringify([sheet?.name, columns]) : 'csv';

  function send(mode: 'check' | 'load') {
    if (!file) {
      return;
    }
    if (mode === 'check') {
      setCheckedWith(choice);
    }
    const data = new FormData();
    data.set('mode', mode);
    if (file.kind === 'csv') {
      data.set('csv', file.text);
    } else {
      data.set('workbook', file.file);
      data.set('sheet', sheet?.name ?? '');
      for (const [field, column] of Object.entries(columns)) {
        data.set(`column.${field}`, String(column));
      }
    }
    startTransition(() => formAction(data));
  }

  function downloadErrors() {
    if (!state.report) {
      return;
    }
    const blob = new Blob([rowErrorsCsv(state.report.invalid)], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'filas-no-cargadas.csv';
    link.click();
    URL.revokeObjectURL(url);
  }

  const report = state.report;
  const canLoad = report?.dryRun === true && report.created > 0 && checkedWith === choice;

  return (
    <div className="stack stack--wide">
      <section className="panel stack" aria-labelledby="import-file-title">
        <h2 id="import-file-title">1. Elige el archivo</h2>
        <p className="panel__detail">
          Un libro de Excel (.xlsx) o un CSV con títulos en la primera fila: <strong>Código del producto</strong>,{' '}
          <strong>Nombre del producto</strong> y <strong>Precio de venta</strong>. Opcionales: Unidad, IVA, Clave SAT y
          Clave unidad SAT. La exportación de Eleventa funciona tal cual. En un libro de Excel eliges la hoja y qué
          columna es cada dato. Los productos cuyo código ya existe no se tocan.
        </p>
        <a className="table__link" href="/plantilla-catalogo.csv" download>
          Descargar plantilla de ejemplo
        </a>
        <label className="file-picker">
          <span className="button button--quiet">Elegir archivo</span>
          <input
            type="file"
            accept=".xlsx,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            onChange={choose}
            aria-label="Archivo del catálogo"
          />
          <span className="file-picker__name" data-testid="chosen-file">
            {reading ? 'Leyendo el libro…' : file ? file.name : 'Ningún archivo elegido'}
          </span>
        </label>
        {readError && (
          <p className="notice notice--danger" role="alert">
            {readError}
          </p>
        )}
        {file?.kind === 'csv' && (
          <div className="form__actions">
            <button type="button" className="button" disabled={pending} onClick={() => send('check')}>
              {pending ? 'Revisando…' : '2. Revisar archivo'}
            </button>
          </div>
        )}
      </section>

      {file?.kind === 'workbook' && (
        <WorkbookMapping
          sheets={file.sheets}
          sheetIndex={sheetIndex}
          columns={columns}
          problem={problem}
          pending={pending}
          onSheet={(index) => pickSheet(file.sheets, index)}
          onColumns={setColumns}
          onCheck={() => send('check')}
        />
      )}

      {state.error && (
        <p className="notice notice--danger" role="alert">
          {state.error}
        </p>
      )}

      {report && <ImportReportView report={report} />}

      {report && (
        <div className="form__actions">
          {report.dryRun && report.created > 0 && !canLoad && (
            <p className="panel__detail">Cambiaste la hoja o las columnas: revisa el archivo otra vez antes de cargarlo.</p>
          )}
          {canLoad && (
            <button type="button" className="button" disabled={pending} onClick={() => send('load')}>
              {pending ? 'Cargando…' : `3. Cargar ${report.created} ${report.created === 1 ? 'producto' : 'productos'}`}
            </button>
          )}
          {report.invalid.length > 0 && (
            <button type="button" className="button button--quiet" onClick={downloadErrors}>
              Descargar filas con errores
            </button>
          )}
          {!report.dryRun && (
            <a className="button button--quiet" href="/catalog">
              Ver el catálogo
            </a>
          )}
        </div>
      )}
    </div>
  );
}
