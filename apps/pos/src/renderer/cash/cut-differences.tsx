import { formatCents } from '@pos-saas/money';
import type { ReactElement } from 'react';

import type { CutComparisonView } from '../../shared/cash-api';
import { formatSignedCents } from '../sale/format';

/**
 * Writes the difference of one form of payment as the cashier reads it.
 *
 * @param differenceCents counted minus expected, negative for a shortage
 * @returns «Cuadra», «Faltan $16.00» or «Sobran $4.00»
 */
export function formatDifference(differenceCents: number): string {
  if (differenceCents === 0) {
    return 'Cuadra';
  }
  return `${differenceCents < 0 ? 'Faltan' : 'Sobran'} ${formatCents(Math.abs(differenceCents))}`;
}

/**
 * The table of a cut: what each form of payment should have, what was counted, and the difference.
 *
 * @param props.comparison what the cut found
 * @param props.label the accessible name of the table
 * @returns the table
 */
export function Differences({ comparison, label = 'Diferencias del corte' }: { readonly comparison: CutComparisonView; readonly label?: string }): ReactElement {
  const rows = [
    ['Efectivo', comparison.cash],
    ['Tarjeta', comparison.card],
    ['Transferencias', comparison.transfer],
  ] as const;
  return (
    <table className="cash-differences" aria-label={label}>
      <thead>
        <tr>
          <th scope="col">Forma de pago</th>
          <th scope="col">Esperado</th>
          <th scope="col">Contado</th>
          <th scope="col">Diferencia</th>
        </tr>
      </thead>
      <tbody>
        {rows.map(([name, line]) => (
          <tr key={name}>
            <th scope="row">{name}</th>
            <td>{formatSignedCents(line.expectedCents)}</td>
            <td>{formatSignedCents(line.countedCents)}</td>
            <td data-off={line.differenceCents !== 0}>{formatDifference(line.differenceCents)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
