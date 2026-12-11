import { formatCents } from '@pos-saas/money';
import { useEffect, useState, type ReactElement } from 'react';

import {
  describePoints,
  LOYALTY_KIND_WORDS,
  SUGGESTED_TRADES,
  type ClubApi,
  type ClubChangeResult,
  type LoyaltySummary,
  type PriceList,
} from '../../shared/club';
import { describeOwnerRefusal } from '../customers/AccountPanel';
import { CheckField, Field, Message, SelectField, useAction } from '../ui/form-parts';

const PUBLIC_PRICE = '';

/**
 * Says why a change of the club was not saved.
 *
 * @param result the answer of the register
 * @returns the message, or null when it was saved
 */
export function describeClubChange(result: ClubChangeResult<unknown>): string | null {
  switch (result.status) {
    case 'saved':
      return null;
    case 'invalid':
      return result.message;
    case 'not_found':
      return 'Ya no existe; cierra y vuelve a abrir.';
    default:
      return describeOwnerRefusal(result);
  }
}

interface ClubPanelProps {
  readonly api: ClubApi;
  readonly customerId: string;
  readonly customerName: string;
  readonly isOwner: boolean;
  readonly onBack: () => void;
}

/**
 * The club of one customer (F2-06): whether he is a member, his trade and his price list, and his points with every
 * movement. Enrolling him or changing his list needs the owner.
 *
 * @param props.api the bridge of the club
 * @param props.customerId the customer
 * @param props.customerName his name
 * @param props.isOwner whether the owner is signed in, who needs no PIN
 * @param props.onBack goes back to the list of customers
 * @returns the panel
 */
export function ClubPanel({ api, customerId, customerName, isOwner, onBack }: ClubPanelProps): ReactElement {
  const [summary, setSummary] = useState<LoyaltySummary | null>(null);
  const [lists, setLists] = useState<readonly PriceList[]>([]);
  const [trade, setTrade] = useState('');
  const [listId, setListId] = useState(PUBLIC_PRICE);
  const [isActive, setIsActive] = useState(true);
  const [pin, setPin] = useState('');
  const { isBusy, message, setMessage, run } = useAction();

  const load = async (): Promise<void> => {
    const [found, priceLists] = await Promise.all([api.summary(customerId), api.priceLists()]);
    setSummary(found);
    setLists(priceLists.filter((list) => list.isActive || list.id === found.member?.priceListId));
    setTrade(found.member?.trade ?? '');
    setListId(found.member?.priceListId ?? PUBLIC_PRICE);
    setIsActive(found.member?.isActive ?? true);
  };

  useEffect(() => {
    run(load);
  }, [customerId]);

  const save = (): void =>
    run(async () => {
      const result = await api.saveMember({
        customerId,
        trade: trade.trim() === '' ? null : trade,
        priceListId: listId === PUBLIC_PRICE ? null : listId,
        isActive,
        ...(isOwner || pin === '' ? {} : { ownerPin: pin }),
      });
      const problem = describeClubChange(result);
      if (problem !== null) {
        setMessage(problem);
        return;
      }
      setPin('');
      await load();
      setMessage(isActive ? `${customerName} quedó en el club.` : `${customerName} salió del club; conserva sus puntos.`);
    });

  const member = summary?.member ?? null;
  return (
    <section className="club-panel" aria-label={`Club de ${customerName}`}>
      <h3>Club de maestros · {customerName}</h3>
      {summary === null ? (
        <p className="empty">Cargando…</p>
      ) : (
        <>
          <p className="club-balance" aria-label="Saldo de puntos">
            <strong>{describePoints(summary.balancePoints)}</strong> · valen {formatCents(summary.balanceValueCents)}
            {member === null ? ' · No es miembro' : member.isActive ? ' · Miembro' : ' · Salió del club'}
          </p>
          <form
            className="club-member-form"
            aria-label="Inscripción al club"
            onSubmit={(event) => {
              event.preventDefault();
              save();
            }}
          >
            <Field label="Oficio" value={trade} onChange={setTrade} maxLength={40} hint={`Por ejemplo: ${SUGGESTED_TRADES.slice(0, 3).join(', ')}`} />
            <SelectField
              label="Lista de precios"
              value={listId}
              onChange={setListId}
              options={[{ value: PUBLIC_PRICE, label: 'Precio público' }, ...lists.map((list) => ({ value: list.id, label: list.name }))]}
            />
            <CheckField label="Es miembro del club" checked={isActive} onChange={setIsActive} />
            {!isOwner && <Field label="PIN del dueño" type="password" numeric="integer" value={pin} onChange={setPin} maxLength={8} />}
            <div className="order-actions">
              <button type="submit" className="button button-primary" disabled={isBusy}>
                {member === null ? 'Inscribir al club' : 'Guardar cambios del club'}
              </button>
            </div>
          </form>
          {summary.entries.length === 0 ? (
            <p className="empty">Sin movimientos de puntos.</p>
          ) : (
            <table className="customer-history" aria-label="Movimientos de puntos">
              <thead>
                <tr>
                  <th>Fecha</th>
                  <th>Movimiento</th>
                  <th>Venta</th>
                  <th>Puntos</th>
                  <th>Saldo</th>
                </tr>
              </thead>
              <tbody>
                {summary.entries.map((entry) => (
                  <tr key={entry.id}>
                    <td>{new Date(entry.occurredAt).toLocaleDateString('es-MX')}</td>
                    <td>
                      {LOYALTY_KIND_WORDS[entry.kind]}
                      {entry.expiresAt !== null && <small> · vencen el {new Date(entry.expiresAt).toLocaleDateString('es-MX')}</small>}
                    </td>
                    <td>{entry.saleFolio === null ? '' : String(entry.saleFolio)}</td>
                    <td>{entry.points > 0 ? `+${entry.points}` : String(entry.points)}</td>
                    <td>{entry.balancePoints}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </>
      )}
      <Message text={message} />
      <div className="order-actions">
        <button type="button" className="button" onClick={onBack}>
          Volver a clientes
        </button>
      </div>
    </section>
  );
}
