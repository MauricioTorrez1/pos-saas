'use client';

/** Opens the print dialog of the browser, where the statement can also be saved as a PDF (F2-10). */
export function PrintButton() {
  return (
    <button type="button" className="button no-print" onClick={() => window.print()}>
      Imprimir o guardar PDF
    </button>
  );
}
