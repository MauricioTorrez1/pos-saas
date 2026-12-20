import { useCallback, useEffect, useState, type ReactElement } from 'react';

import { MAX_CLOUD_INPUT_LENGTH, parseEnrollmentInput, type CloudApi, type CloudLinkStatus, type ConnectCloudResult } from '../../shared/cloud-link';
import { Field, Message, useAction } from '../ui/form-parts';
import { useWindowKeys } from '../ui/use-window-keys';

const MOMENT = new Intl.DateTimeFormat('es-MX', { dateStyle: 'medium', timeStyle: 'short' });
/** How often the status is read again while the view is open, so the pending count moves as the outbox empties. */
const REFRESH_MS = 5_000;

interface CloudLinkViewProps {
  readonly cloudApi: CloudApi;
  readonly onBack: () => void;
}

/**
 * Administración → «Conectar a la nube» (E1-82, ADR 0117). The owner scans the QR of the operator command with a 2D
 * scanner, which types it and presses Enter, or types the key and the address. The view shows whether the register is
 * connected, its last good sync and how many operations wait. Selling never depends on any of this.
 *
 * @param props.cloudApi bridge to the connection of the register
 * @param props.onBack returns to the menu of Administración
 * @returns the view
 */
export function CloudLinkView({ cloudApi, onBack }: CloudLinkViewProps): ReactElement {
  const [cloud, setCloud] = useState<CloudLinkStatus | null>(null);
  const [input, setInput] = useState('');
  const [coreUrl, setCoreUrl] = useState('');
  const [note, setNote] = useState<string | null>(null);
  const [confirmingDisconnect, setConfirmingDisconnect] = useState(false);
  const { isBusy, message, setMessage, run } = useAction();

  const refresh = useCallback(
    () =>
      cloudApi.cloudStatus().then(
        (status) => {
          setCloud(status);
          setCoreUrl((current) => (current === '' && status.coreUrl !== null ? status.coreUrl : current));
        },
        () => setMessage('No se pudo leer el estado de la conexión.'),
      ),
    [cloudApi, setMessage],
  );

  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), REFRESH_MS);
    return () => clearInterval(timer);
  }, [refresh]);

  const changeInput = (value: string): void => {
    setInput(value);
    const found = parseEnrollmentInput(value).coreUrl;
    if (found !== null) {
      setCoreUrl(found);
    }
  };

  const connect = (): void => {
    if (parseEnrollmentInput(input).key === null) {
      setMessage('Escanea el QR o escribe la clave de 8 caracteres, como K7M4-Q2XP.');
      return;
    }
    run(async () => {
      setNote(null);
      const result = await cloudApi.connectCloud({ input, coreUrl });
      if (result.status === 'connected') {
        setCloud(result.cloud);
        setInput('');
        setNote('Caja conectada. Las ventas guardadas empiezan a subir solas.');
        return;
      }
      setMessage(describeFailure(result));
    });
  };

  const disconnect = (): void => {
    if (!confirmingDisconnect) {
      setConfirmingDisconnect(true);
      return;
    }
    run(async () => {
      setConfirmingDisconnect(false);
      setCloud(await cloudApi.disconnectCloud());
      setNote('Caja desconectada. Sigue vendiendo igual y guarda las ventas hasta que la conectes otra vez.');
    });
  };

  const canConnect = cloud !== null && cloud.source === 'none' && cloud.canStoreCredential;
  const canDisconnect = cloud !== null && cloud.source === 'enrolled';
  useWindowKeys(
    {
      F2: canConnect ? connect : undefined,
      F4: canDisconnect ? disconnect : undefined,
      Escape: confirmingDisconnect ? () => setConfirmingDisconnect(false) : onBack,
    },
    isBusy,
  );

  return (
    <>
      <h2 id="admin-title">Conectar a la nube</h2>
      <CloudSummary cloud={cloud} />
      {note !== null && (
        <p className="notice notice-info" role="status">
          {note}
        </p>
      )}
      {cloud?.source === 'environment' && (
        <p className="notice notice-info" role="note">
          Esta caja se conectó con la configuración de arranque (POS_SYNC_URL). Aquí solo se ve el estado.
        </p>
      )}
      {cloud !== null && cloud.source === 'none' && !cloud.canStoreCredential && (
        <p className="notice" role="alert">
          Windows no puede proteger la credencial en esta computadora, así que la caja no se conecta. Sigue vendiendo igual.
        </p>
      )}
      {canConnect && (
        <>
          <p>
            En tu PC corre el comando de «Conectar la caja» de la guía. Escanea aquí el QR con el lector, o escribe la clave y la dirección del núcleo. La clave sirve una vez y caduca en 15 minutos.
          </p>
          <Field label="QR o clave" value={input} onChange={changeInput} autoFocus maxLength={MAX_CLOUD_INPUT_LENGTH} hint="Ejemplo: K7M4-Q2XP" onEnter={connect} />
          <Field
            label="Dirección del núcleo"
            value={coreUrl}
            onChange={setCoreUrl}
            maxLength={MAX_CLOUD_INPUT_LENGTH}
            hint="El QR la llena solo. Si tecleas la clave, copia la dirección https que imprimió el comando."
            onEnter={connect}
          />
        </>
      )}
      {confirmingDisconnect && (
        <p className="notice" role="alert">
          ¿Desconectar esta caja? Deja de subir ventas y se borra su credencial de esta computadora; las ventas se quedan guardadas. Oprime F4 otra vez para confirmar o Esc para cancelar.
        </p>
      )}
      <Message text={message} />
      <div className="payment-actions">
        <button type="button" className="button" tabIndex={-1} disabled={isBusy} onClick={confirmingDisconnect ? () => setConfirmingDisconnect(false) : onBack}>
          {confirmingDisconnect ? 'Cancelar' : 'Volver'} <kbd>Esc</kbd>
        </button>
        {canDisconnect && (
          <button type="button" className="button" tabIndex={-1} disabled={isBusy} onClick={disconnect}>
            {confirmingDisconnect ? 'Sí, desconectar' : 'Desconectar'} <kbd>F4</kbd>
          </button>
        )}
        {canConnect && (
          <button type="button" className="button button-primary" tabIndex={-1} disabled={isBusy} onClick={connect}>
            {isBusy ? 'Conectando…' : 'Conectar'} <kbd>F2</kbd>
          </button>
        )}
      </div>
    </>
  );
}

function describeFailure(result: Exclude<ConnectCloudResult, { readonly status: 'connected' }>): string {
  switch (result.status) {
    case 'invalid_input':
      return 'No se encontró una clave. Escanea el QR o escribe la clave de 8 caracteres, como K7M4-Q2XP.';
    case 'invalid_core_url':
      return 'Falta la dirección del núcleo o no es válida. Debe empezar con https://, como la imprimió el comando.';
    case 'rejected':
      return 'El núcleo no aceptó la clave: está mal escrita, ya se usó o caducó. Corre el comando otra vez para tener una nueva.';
    case 'too_many_attempts':
      return `Hubo demasiadas claves equivocadas. Espera ${Math.ceil(result.retryAfterSeconds / 60)} minutos y usa una clave nueva.`;
    case 'unreachable':
      return result.message;
    case 'no_secure_storage':
      return 'Windows no puede proteger la credencial en esta computadora, así que la caja no se conecta.';
    case 'managed_by_environment':
      return 'Esta caja se conectó con la configuración de arranque; aquí no se cambia.';
  }
}

/** The loops report in English for the log; the owner reads what to do. */
function describeSyncProblem(problem: string): string {
  if (problem.includes('401')) {
    return 'El núcleo ya no reconoce esta caja. Desconéctala y conéctala con una clave nueva.';
  }
  return 'No se pudo hablar con el núcleo. La caja lo vuelve a intentar sola; revisa el internet si sigue así.';
}

function CloudSummary({ cloud }: { readonly cloud: CloudLinkStatus | null }): ReactElement | null {
  if (cloud === null) {
    return null;
  }
  return (
    <dl className="summary-rows" aria-label="Estado de la conexión">
      <div>
        <dt>Estado</dt>
        <dd>{cloud.connected ? 'Conectada' : 'Sin conexión'}</dd>
      </div>
      {cloud.coreUrl !== null && (
        <div>
          <dt>Núcleo</dt>
          <dd>{cloud.coreUrl}</dd>
        </div>
      )}
      {cloud.registerCode !== null && (
        <div>
          <dt>Caja en la nube</dt>
          <dd>{cloud.registerCode}</dd>
        </div>
      )}
      {cloud.connected && (
        <div>
          <dt>Última sincronización</dt>
          <dd>{cloud.lastSyncAt === null ? 'Todavía ninguna desde que se abrió la caja' : MOMENT.format(new Date(cloud.lastSyncAt))}</dd>
        </div>
      )}
      <div>
        <dt>Operaciones por subir</dt>
        <dd>{cloud.pending}</dd>
      </div>
      {cloud.connected && cloud.lastError !== null && (
        <div>
          <dt>Último aviso</dt>
          <dd>{describeSyncProblem(cloud.lastError)}</dd>
        </div>
      )}
    </dl>
  );
}
