import { formatCents } from '@pos-saas/money';
import { useCallback, useEffect, useState, type ReactElement } from 'react';

import { captureDayLabel } from '../../shared/capture-day';
import type { CutDetail, CutRevisionKind } from '../../shared/cut-revision';
import type { CutSummary, CutTicketApi } from '../../shared/cut-ticket';
import { Message, useAction } from '../ui/form-parts';
import { useWindowKeys } from '../ui/use-window-keys';
import { CutTicketActions } from './CutTicketActions';
import { CorrectCutView, CutVersions, RedoCutView } from './CutRevisionViews';

const MOMENT = new Intl.DateTimeFormat('es-MX', { dateStyle: 'medium', timeStyle: 'short' });

const REVISION_BADGES: Readonly<Record<CutRevisionKind, string>> = { correction: 'Corregido', redo: 'Anulado y rehecho' };

function differenceLabel(differenceCents: number): string {
  if (differenceCents === 0) {
    return 'Cuadra';
  }
  return `${differenceCents < 0 ? 'Faltan' : 'Sobran'} ${formatCents(Math.abs(differenceCents))}`;
}

type Mode = 'list' | 'correct' | 'redo';

interface CutHistoryViewProps {
  readonly cutTicketApi: CutTicketApi;
  readonly onBack: () => void;
  /** True when the owner is signed in: a cashier needs the owner's PIN to change a cut. */
  readonly isOwner?: boolean;
}

/**
 * The latest cuts of the register, to see or print again the ticket of any of them (E1-69), and to correct one of the last
 * 7 days or void it and count again (E1-78). The arrows move between cuts; F2 prints, F6 corrects, F7 voids and redoes.
 *
 * @param props.cutTicketApi bridge of the cut ticket
 * @param props.onBack called to go back to the cash
 * @param props.isOwner whether the owner is signed in
 * @returns the list, the actions and the versions of the chosen cut
 */
export function CutHistoryView({ cutTicketApi, onBack, isOwner = false }: CutHistoryViewProps): ReactElement {
  const [cuts, setCuts] = useState<readonly CutSummary[] | null>(null);
  const [chosen, setChosen] = useState(0);
  const [detail, setDetail] = useState<CutDetail | null>(null);
  const [mode, setMode] = useState<Mode>('list');
  const [info, setInfo] = useState<string | null>(null);
  const { message, setMessage } = useAction();

  const loadCuts = useCallback((): void => {
    cutTicketApi.listCuts().then(setCuts, () => setMessage('No se pudo leer la lista de cortes.'));
  }, [cutTicketApi, setMessage]);
  useEffect(loadCuts, [loadCuts]);

  const cut = cuts?.[chosen];
  useEffect(() => {
    setDetail(null);
    if (cut === undefined) {
      return;
    }
    cutTicketApi.detail(cut.cutId).then(setDetail, () => setMessage('No se pudieron leer las versiones del corte.'));
  }, [cutTicketApi, cut, setMessage]);

  if (mode !== 'list' && detail !== null && cut !== undefined) {
    const onRevised = (revised: CutDetail): void => {
      setDetail(revised);
      setMode('list');
      setInfo(mode === 'redo' ? `Corte ${cut.folio} anulado y rehecho.` : `Corte ${cut.folio} corregido.`);
      loadCuts();
    };
    const props = { cutTicketApi, detail, folio: cut.folio, isOwner, onRevised, onBack: () => setMode('list') };
    return mode === 'correct' ? <CorrectCutView {...props} /> : <RedoCutView {...props} />;
  }
  return (
    <CutList
      cuts={cuts}
      chosen={chosen}
      onChoose={setChosen}
      detail={detail}
      cutTicketApi={cutTicketApi}
      message={message}
      info={info}
      onRevise={(next) => {
        setInfo(null);
        setMode(next);
      }}
      onBack={onBack}
    />
  );
}

interface CutListProps {
  readonly cuts: readonly CutSummary[] | null;
  readonly chosen: number;
  readonly onChoose: (index: number) => void;
  readonly detail: CutDetail | null;
  readonly cutTicketApi: CutTicketApi;
  readonly message: string | null;
  readonly info: string | null;
  readonly onRevise: (mode: Exclude<Mode, 'list'>) => void;
  readonly onBack: () => void;
}

function CutList({ cuts, chosen, onChoose, detail, cutTicketApi, message, info, onRevise, onBack }: CutListProps): ReactElement {
  const cut = cuts?.[chosen];
  const canRevise = cut !== undefined && cut.canRevise && detail !== null && detail.cutId === cut.cutId;
  const move = (step: number): void => onChoose(Math.min(Math.max(chosen + step, 0), Math.max((cuts?.length ?? 1) - 1, 0)));
  useWindowKeys({
    Escape: onBack,
    ArrowDown: () => move(1),
    ArrowUp: () => move(-1),
    F6: canRevise ? () => onRevise('correct') : undefined,
    F7: canRevise ? () => onRevise('redo') : undefined,
  });

  return (
    <>
      <h2 id="cash-title">Cortes anteriores</h2>
      <Message text={message} />
      {info !== null && (
        <p className="notice notice-info" role="status">
          {info}
        </p>
      )}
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
                <tr key={summary.cutId} aria-selected={index === chosen} data-selected={index === chosen} onClick={() => onChoose(index)}>
                  <th scope="row">
                    {summary.folio}
                    {summary.isSupplementary && ' (suplementario)'}
                    {summary.revision !== null && <span className="cut-version-badge">{REVISION_BADGES[summary.revision]}</span>}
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
      {detail !== null && <CutVersions versions={detail.versions} />}
      {cut !== undefined && !cut.canRevise && <p className="quantity-price">Este corte tiene más de 7 días: se puede ver y reimprimir, pero ya no cambiar.</p>}
      <div className="payment-actions">
        <button type="button" className="button" tabIndex={-1} onClick={onBack}>
          Volver <kbd>Esc</kbd>
        </button>
        {canRevise && (
          <>
            <button type="button" className="button" tabIndex={-1} onClick={() => onRevise('correct')}>
              Corregir corte <kbd>F6</kbd>
            </button>
            <button type="button" className="button" tabIndex={-1} onClick={() => onRevise('redo')}>
              Anular y rehacer <kbd>F7</kbd>
            </button>
          </>
        )}
      </div>
    </>
  );
}
