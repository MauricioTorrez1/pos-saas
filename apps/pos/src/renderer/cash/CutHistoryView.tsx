import { formatCents } from '@pos-saas/money';
import { useEffect, useState, type ReactElement } from 'react';

import { captureDayLabel } from '../../shared/capture-day';
import type { CutSummary, CutTicketApi } from '../../shared/cut-ticket';
import { Message, useAction } from '../ui/form-parts';
import { useWindowKeys } from '../ui/use-window-keys';
import { CutTicketActions } from './CutTicketActions';

const MOMENT = new Intl.DateTimeFormat('es-MX', { dateStyle: 'medium', timeStyle: 'short' });

function differenceLabel(differenceCents: number): string {
  if (differenceCents === 0) {
    return 'Cuadra';
  }
  return `${differenceCents < 0 ? 'Faltan' : 'Sobran'} ${formatCents(Math.abs(differenceCents))}`;
}

/**
 * The latest cuts of the register, to see or print again the ticket of any of them (E1-69). The arrows move between cuts
 * and the ticket of the chosen one prints with F2.
 *
 * @param props.cutTicketApi bridge of the cut ticket
 * @param props.onBack called to go back to the cash
 * @returns the list and the actions of the chosen cut
 */
export function CutHistoryView({ cutTicketApi, onBack }: { readonly cutTicketApi: CutTicketApi; readonly onBack: () => void }): ReactElement {
  const [cuts, setCuts] = useState<readonly CutSummary[] | null>(null);
  const [chosen, setChosen] = useState(0);
  const { message, setMessage } = useAction();

  useEffect(() => {
    cutTicketApi.listCuts().then(setCuts, () => setMessage('No se pudo leer la lista de cortes.'));
  }, [cutTicketApi, setMessage]);

  const move = (step: number): void => setChosen((current) => Math.min(Math.max(current + step, 0), Math.max((cuts?.length ?? 1) - 1, 0)));
  useWindowKeys({ Escape: onBack, ArrowDown: () => move(1), ArrowUp: () => move(-1) });

  const cut = cuts?.[chosen];
  return (
    <>
      <h2 id="cash-title">Cortes anteriores</h2>
      <Message text={message} />
      {cuts !== null && cuts.length === 0 && <p>Todavía no hay cortes.</p>}
      {cuts !== null && cuts.length > 0 && (
        <div className="scroll-area cut-history">
          <table className="cash-differences" aria-label="Cortes anteriores">
            <thead>
              <tr>
                <th scope="col">Corte</th>
                <th scope="col">Día</th>
                <th scope="col">Hizo el corte</th>
                <th scope="col">Efectivo</th>
              </tr>
            </thead>
            <tbody>
              {cuts.map((summary, index) => (
                <tr key={summary.cutId} aria-selected={index === chosen} data-selected={index === chosen} onClick={() => setChosen(index)}>
                  <th scope="row">
                    {summary.folio}
                    {summary.isSupplementary && ' (suplementario)'}
                  </th>
                  <td>{captureDayLabel(summary.businessDay)}</td>
                  <td>
                    {summary.cutBy} · {MOMENT.format(new Date(summary.cutAt))}
                  </td>
                  <td data-off={summary.cashDifferenceCents !== 0}>{differenceLabel(summary.cashDifferenceCents)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {cut !== undefined && <CutTicketActions cutTicketApi={cutTicketApi} cutId={cut.cutId} followsPolicy={false} />}
      <div className="payment-actions">
        <button type="button" className="button" tabIndex={-1} onClick={onBack}>
          Volver <kbd>Esc</kbd>
        </button>
      </div>
    </>
  );
}
