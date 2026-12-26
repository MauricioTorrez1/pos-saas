import { useEffect, useState, type ReactElement } from 'react';

import { NEAR_EXPIRY_DAYS, type ExpiryAlert, type TraceabilityApi } from '../../shared/traceability';
import { describeRefusal } from '../purchasing/order-form';
import { formatQuantity } from '../sale/format';
import { CompactNotice } from '../ui/CompactNotice';
import { Field, Message, useAction } from '../ui/form-parts';
import { ModalDialog } from '../ui/ModalDialog';
import { useWindowKeys } from '../ui/use-window-keys';

interface ExpiryNoticeProps {
  readonly api: Pick<TraceabilityApi, 'expiryAlerts' | 'writeOffLot'>;
  readonly isOwner: boolean;
  /** Tells the screen the list is open, so the keys of the sale wait. */
  readonly onOpenChange: (isOpen: boolean) => void;
}

/**
 * Says when a lot expires the way the owner reads it in the list.
 *
 * @param alert the lot
 * @returns such as «caduca en 5 días», «caduca hoy» or «caducó hace 3 días»
 */
export function daysLeftText(alert: Pick<ExpiryAlert, 'daysLeft'>): string {
  if (alert.daysLeft === 0) {
    return 'caduca hoy';
  }
  const days = Math.abs(alert.daysLeft);
  const unit = days === 1 ? 'día' : 'días';
  return alert.daysLeft > 0 ? `caduca en ${days} ${unit}` : `caducó hace ${days} ${unit}`;
}

/**
 * The notice of the lots that expire within the next days or already expired (F4-16), in the line of notices of the register
 * (E1-67). It never takes the screen from the sale: the list opens when asked, and from it the owner writes off what is left
 * of a lot as waste, which leaves the stock and is sent to the core.
 *
 * @param props.api bridge of the traceability
 * @param props.isOwner whether the person at the register is the owner
 * @param props.onOpenChange called when the list opens or closes
 * @returns the notice, or nothing while no lot is near its expiry
 */
export function ExpiryNotice({ api, isOwner, onOpenChange }: ExpiryNoticeProps): ReactElement | null {
  const [alerts, setAlerts] = useState<readonly ExpiryAlert[]>([]);
  const [isDismissed, setIsDismissed] = useState(false);
  const [isOpen, setIsOpen] = useState(false);
  const [pin, setPin] = useState('');
  const [note, setNote] = useState<string | null>(null);
  const { isBusy, message, setMessage, run } = useAction();

  const load = async (): Promise<void> => {
    setAlerts(await api.expiryAlerts());
  };

  useEffect(() => {
    load().catch(() => setAlerts([]));
  }, [api]);

  const close = (): void => {
    setIsOpen(false);
    setNote(null);
    setMessage(null);
    onOpenChange(false);
  };

  const writeOff = (alert: ExpiryAlert): void => {
    setNote(null);
    if (!isOwner && pin === '') {
      setMessage('Pídele al dueño que escriba su PIN.');
      return;
    }
    run(async () => {
      const result = await api.writeOffLot({ lotId: alert.lotId, quantityMilli: alert.quantityMilli, reason: alert.daysLeft < 0 ? 'Caducado' : 'Por caducar', ...(isOwner ? {} : { ownerPin: pin }) });
      setPin('');
      if (result.status === 'saved') {
        setNote(`Listo. Salieron ${formatQuantity({ milli: alert.quantityMilli, unit: alert.unit })} de ${alert.productName} como merma.`);
        await load();
      } else if (result.status === 'lot_not_found') {
        setMessage('Ese lote ya no está en la caja.');
        await load();
      } else if (result.status === 'exceeds_lot') {
        setMessage('Del lote queda menos de lo que dice la lista. Revísala de nuevo.');
        await load();
      } else {
        setMessage(describeRefusal(result));
      }
    });
  };

  useWindowKeys({ Escape: isOpen ? close : undefined }, isBusy || !isOpen);

  if (alerts.length === 0 && !isOpen) {
    return null;
  }
  const expired = alerts.filter((alert) => alert.daysLeft < 0).length;
  return (
    <>
      {!isDismissed && alerts.length > 0 && (
        <CompactNotice
          tone={expired > 0 ? 'warning' : 'info'}
          label="Caducidades"
          text={expired > 0 ? `${expired} lote${expired === 1 ? '' : 's'} ya caducó y sigue en existencia.` : `${alerts.length} lote${alerts.length === 1 ? '' : 's'} caduca en los próximos ${NEAR_EXPIRY_DAYS} días.`}
          details="Al vender, la caja toma primero el lote que caduca antes y nunca uno caducado, salvo que lo elijas."
          action={{
            label: 'Ver lotes',
            onClick: () => {
              setIsOpen(true);
              onOpenChange(true);
            },
          }}
          onDismiss={() => setIsDismissed(true)}
        />
      )}
      {isOpen && (
        <ModalDialog titleId="expiry-title" className="cash order-dialog">
          <h2 id="expiry-title">Lotes por caducar</h2>
          {alerts.length === 0 ? (
            <p>No queda ningún lote por caducar.</p>
          ) : (
            <table className="order-lines" aria-label="Lotes por caducar">
              <thead>
                <tr>
                  <th scope="col">Producto</th>
                  <th scope="col">Lote</th>
                  <th scope="col">Caducidad</th>
                  <th scope="col">Queda</th>
                  <th scope="col">
                    <span className="visually-hidden">Acción</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {alerts.map((alert) => (
                  <tr key={alert.lotId} data-expired={alert.daysLeft < 0}>
                    <td>{alert.productName}</td>
                    <td>{alert.code}</td>
                    <td>
                      {alert.expiresOn} · {daysLeftText(alert)}
                    </td>
                    <td>{formatQuantity({ milli: alert.quantityMilli, unit: alert.unit })}</td>
                    <td>
                      <button type="button" className="button" disabled={isBusy} aria-label={`Dar de baja el lote ${alert.code} de ${alert.productName}`} onClick={() => writeOff(alert)}>
                        Dar de baja
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {!isOwner && alerts.length > 0 && <Field label="PIN del dueño" numeric="integer" value={pin} onChange={setPin} type="password" maxLength={8} />}
          {note !== null && (
            <p className="notice notice-info" role="status">
              {note}
            </p>
          )}
          <Message text={message} />
          <div className="payment-actions">
            <button type="button" className="button" onClick={close}>
              Volver <kbd>Esc</kbd>
            </button>
          </div>
        </ModalDialog>
      )}
    </>
  );
}
