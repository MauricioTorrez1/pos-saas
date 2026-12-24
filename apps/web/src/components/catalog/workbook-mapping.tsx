'use client';

import { WORKBOOK_FIELDS, type WorkbookColumns, type WorkbookField, type WorkbookSheet } from '@/lib/catalog/types';
import { REQUIRED_WORKBOOK_FIELDS, WORKBOOK_FIELD_LABELS, columnLetter } from '@/lib/catalog/workbook';

interface WorkbookMappingProps {
  sheets: WorkbookSheet[];
  sheetIndex: number;
  columns: WorkbookColumns;
  /** Why the sheet cannot be checked yet, or `null`. */
  problem: string | null;
  pending: boolean;
  onSheet: (index: number) => void;
  onColumns: (columns: WorkbookColumns) => void;
  onCheck: () => void;
}

/**
 * Lets the owner pick the sheet of a workbook and say which column fills each field, with the first rows of the
 * sheet in view so the choice is made looking at the data, not at the titles alone (F4-12).
 */
export function WorkbookMapping({
  sheets,
  sheetIndex,
  columns,
  problem,
  pending,
  onSheet,
  onColumns,
  onCheck,
}: WorkbookMappingProps) {
  const sheet = sheets[sheetIndex];
  const titles = sheet?.rows[0]?.cells ?? [];
  const width = Math.max(0, ...(sheet?.rows.map((row) => row.cells.length) ?? []));

  function setColumn(field: WorkbookField, value: string) {
    const next = { ...columns };
    if (value === '') {
      delete next[field];
    } else {
      next[field] = Number(value);
    }
    onColumns(next);
  }

  return (
    <section className="panel stack" aria-labelledby="workbook-title">
      <h2 id="workbook-title">Hoja y columnas</h2>
      <div className="field field--narrow">
        <label htmlFor="workbook-sheet">Hoja</label>
        <select id="workbook-sheet" value={sheetIndex} onChange={(event) => onSheet(Number(event.target.value))}>
          {sheets.map((option, index) => (
            <option key={option.name} value={index}>
              {option.hidden ? `${option.name} (oculta)` : option.name}
            </option>
          ))}
        </select>
      </div>

      {sheet && sheet.rows.length === 0 && <p className="panel__detail">Esta hoja está vacía.</p>}

      {sheet && sheet.rows.length > 0 && (
        <>
          <p className="panel__detail">
            La primera fila con datos son los títulos. Revisa que cada dato tome la columna correcta.
          </p>
          <div className="table-wrap table-wrap--short">
            <table className="table" aria-label="Primeras filas de la hoja">
              <thead>
                <tr>
                  <th scope="col">Fila</th>
                  {Array.from({ length: width }, (_, column) => (
                    <th key={column} scope="col">
                      {columnLetter(column)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {sheet.rows.map((row) => (
                  <tr key={row.line}>
                    <td className="table__number">{row.line}</td>
                    {Array.from({ length: width }, (_, column) => (
                      <td key={column}>{row.cells[column] ?? ''}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="grid grid--fill">
            {WORKBOOK_FIELDS.map((field) => (
              <div className="field" key={field}>
                <label htmlFor={`column-${field}`}>
                  {WORKBOOK_FIELD_LABELS[field]}
                  {REQUIRED_WORKBOOK_FIELDS.includes(field) ? ' *' : ''}
                </label>
                <select
                  id={`column-${field}`}
                  value={columns[field] === undefined ? '' : String(columns[field])}
                  onChange={(event) => setColumn(field, event.target.value)}
                >
                  <option value="">— Ninguna —</option>
                  {titles.map((title, column) => (
                    <option key={column} value={column}>
                      {title ? `${columnLetter(column)} · ${title}` : columnLetter(column)}
                    </option>
                  ))}
                </select>
              </div>
            ))}
          </div>
        </>
      )}

      {problem && sheet && sheet.rows.length > 0 && <p className="field__hint">{problem}</p>}

      <div className="form__actions">
        <button type="button" className="button" disabled={problem !== null || pending} onClick={onCheck}>
          {pending ? 'Revisando…' : '2. Revisar archivo'}
        </button>
      </div>
    </section>
  );
}
