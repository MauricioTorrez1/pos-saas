import { useEffect, useState, type ReactElement } from 'react';

import {
  CUT_TICKET_PRINT_POLICIES,
  CUT_TICKET_VERSIONS,
  type CutTicketApi,
  type CutTicketPrintPolicy,
  type CutTicketSettings,
  type CutTicketVersion,
} from '../../shared/cut-ticket';
import { CheckField, Message, SelectField, useAction } from '../ui/form-parts';

const POLICY_LABELS: Readonly<Record<CutTicketPrintPolicy, string>> = {
  ask: 'Preguntar al terminar el corte',
  always: 'Imprimir siempre al terminar el corte',
  never: 'No imprimir (se imprime desde Cortes anteriores)',
};

const VERSION_LABELS: Readonly<Record<CutTicketVersion, string>> = {
  short: 'Corto: conteo, efectivo, formas de pago y ventas',
  full: 'Completo: además indicadores, más vendidos, costo y utilidad',
};

/**
 * How the ticket of each cash cut prints (E1-69): when, how long, and whether a cashier sees cost and profit. Only the
 * owner opens the settings, and the main process checks it again when saving.
 *
 * @param props.cutTicketApi bridge of the cut ticket
 * @returns the tab
 */
export function CutTicketSettingsTab({ cutTicketApi }: { readonly cutTicketApi: CutTicketApi }): ReactElement {
  const [settings, setSettings] = useState<CutTicketSettings | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const { isBusy, message, setMessage, run } = useAction();

  useEffect(() => {
    cutTicketApi.getSettings().then(setSettings, () => setMessage('No se pudo leer cómo se imprime el ticket del corte.'));
  }, [cutTicketApi, setMessage]);

  if (settings === null) {
    return <Message text={message} />;
  }
  const change = (patch: Partial<CutTicketSettings>): void => {
    setSettings({ ...settings, ...patch });
    setInfo(null);
  };

  return (
    <section aria-label="Ticket del corte">
      <p>El ticket del corte sale en la impresora de tickets, con el mismo nombre, papel y letra del diseño del ticket.</p>
      <SelectField
        label="Al hacer el corte"
        value={settings.printPolicy}
        onChange={(value) => change({ printPolicy: value as CutTicketPrintPolicy })}
        options={CUT_TICKET_PRINT_POLICIES.map((policy) => ({ value: policy, label: POLICY_LABELS[policy] }))}
      />
      <SelectField
        label="Versión del ticket"
        value={settings.version}
        onChange={(value) => change({ version: value as CutTicketVersion })}
        options={CUT_TICKET_VERSIONS.map((version) => ({ value: version, label: VERSION_LABELS[version] }))}
      />
      <CheckField
        label="Mostrar costo y utilidad cuando el corte lo hace un cajero"
        checked={settings.cashierSeesProfit}
        onChange={(cashierSeesProfit) => change({ cashierSeesProfit })}
      />
      <p>
        <small>Recomendado: apagado. El costo y la utilidad son números del dueño; tú los ves siempre en el ticket completo.</small>
      </p>
      <Message text={message} />
      {info !== null && (
        <p className="notice notice-info" role="status">
          {info}
        </p>
      )}
      <div className="settings-actions">
        <button
          type="button"
          className="button button-primary"
          disabled={isBusy}
          onClick={() =>
            run(async () => {
              await cutTicketApi.saveSettings(settings);
              setInfo('Guardado. El siguiente corte ya imprime así.');
            })
          }
        >
          Guardar ticket del corte
        </button>
      </div>
    </section>
  );
}
