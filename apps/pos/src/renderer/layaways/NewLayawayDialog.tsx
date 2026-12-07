import { formatCents } from '@pos-saas/money';
import { useState, type ReactElement } from 'react';

import {
  COLLECTED_METHOD_WORDS,
  COLLECTED_METHODS,
  LAYAWAY_DAYS,
  minimumDeposit,
  type CollectedMethod,
  type CreateLayawayRequest,
  type Layaway,
  type LayawaysApi,
} from '../../shared/accounts';
import { readTypedCents } from '../checkout/amount-input';
import { Field, Message, SelectField, useAction } from '../ui/form-parts';
import { Modal } from '../ui/Modal';

const METHOD_OPTIONS = COLLECTED_METHODS.map((value) => ({ value, label: COLLECTED_METHOD_WORDS[value] }));

interface NewLayawayDialogProps {
  readonly api: LayawaysApi;
  readonly customerName: string;
  /** The sale on the screen, as the layaway keeps it. */
  readonly request: Omit<CreateLayawayRequest, 'depositCents' | 'method' | 'reference'>;
  readonly totalCents: number;
  readonly onCreated: (layaway: Layaway) => void;
  readonly onCancel: () => void;
}

/**
 * Turns the sale on the screen into a layaway (F2-08): the customer leaves a first payment of at least 10 % and the
 * goods stay in the store for 30 days. Nothing leaves the stock until the pickup.
 *
 * @param props.api the bridge of the layaways
 * @param props.customerName who it is for
 * @param props.request the customer and the lines of the sale
 * @param props.totalCents what the goods cost
 * @param props.onCreated called with the layaway once it is saved
 * @param props.onCancel goes back to the sale
 * @returns the dialog
 */
export function NewLayawayDialog({ api, customerName, request, totalCents, onCreated, onCancel }: NewLayawayDialogProps): ReactElement {
  const minimumCents = minimumDeposit(totalCents);
  const [depositText, setDepositText] = useState(formatCents(minimumCents).replace(/[$,]/gu, ''));
  const [method, setMethod] = useState<CollectedMethod>('cash');
  const [reference, setReference] = useState('');
  const { isBusy, message, setMessage, run } = useAction();

  const create = (): void =>
    run(async () => {
      const depositCents = readTypedCents(depositText);
      if (depositCents === null) {
        setMessage('Escribe el anticipo, por ejemplo 200 o 200.50.');
        return;
      }
      const result = await api.create({ ...request, depositCents, method, reference: method === 'cash' ? null : reference });
      if (result.status === 'created') {
        onCreated(result.layaway);
      } else if (result.status === 'cash_closed') {
        setMessage('Abre la caja para recibir el anticipo.');
      } else {
        setMessage(result.message);
      }
    });

  return (
    <Modal title={`Apartar para ${customerName}`} onClose={onCancel}>
      <p>
        Total {formatCents(totalCents)}. Anticipo mínimo {formatCents(minimumCents)}. La mercancía se guarda {String(LAYAWAY_DAYS)} días.
      </p>
      <Field label="Anticipo" numeric="decimal" value={depositText} onChange={setDepositText} autoFocus maxLength={12} />
      <SelectField label="Forma de pago" value={method} onChange={setMethod} options={METHOD_OPTIONS} />
      {method !== 'cash' && (
        <Field label={method === 'transfer' ? 'Referencia de la transferencia' : 'Folio de la terminal'} value={reference} onChange={setReference} maxLength={60} onEnter={create} />
      )}
      <Message text={message} />
      <div className="order-actions">
        <button type="button" className="button" onClick={onCancel}>
          Volver a la venta <kbd>Esc</kbd>
        </button>
        <button type="button" className="button button-primary" disabled={isBusy} onClick={create}>
          Apartar
        </button>
      </div>
    </Modal>
  );
}
