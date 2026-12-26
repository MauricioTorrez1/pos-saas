import { useEffect, useState, type ReactElement } from 'react';

import type { TransfersApi } from '../../shared/branches';
import { CompactNotice } from '../ui/CompactNotice';

interface TransfersNoticeProps {
  readonly api: Pick<TransfersApi, 'incomingCount'>;
  /** Changes when something was received, so the count is read again. */
  readonly refreshKey: number;
  readonly onOpen: () => void;
}

/** How often the count is read again while the register sells, since the branch feed brings transfers in the background. */
const REFRESH_MS = 60_000;

/**
 * The notice of the transfers on their way to this branch (F4-06, ADR 0151), in the line of notices of the register. It
 * never takes the screen from the sale: «Traspasos» opens when asked.
 *
 * @param props.api bridge of the transfers
 * @param props.refreshKey changes after a receipt
 * @param props.onOpen opens «Traspasos»
 * @returns the notice, or nothing while no transfer waits
 */
export function TransfersNotice({ api, refreshKey, onOpen }: TransfersNoticeProps): ReactElement | null {
  const [count, setCount] = useState(0);
  const [isDismissed, setIsDismissed] = useState(false);

  useEffect(() => {
    const read = (): void => {
      api.incomingCount().then(setCount).catch(() => setCount(0));
    };
    read();
    const timer = setInterval(read, REFRESH_MS);
    return () => clearInterval(timer);
  }, [api, refreshKey]);

  if (count === 0 || isDismissed) {
    return null;
  }
  return (
    <CompactNotice
      tone="info"
      label="Traspasos"
      text={`${count} traspaso${count === 1 ? '' : 's'} en camino a esta sucursal.`}
      details="Cuando llegue la mercancía, cuéntala y recíbela para que entre a la existencia."
      action={{ label: 'Ver traspasos', onClick: onOpen }}
      onDismiss={() => setIsDismissed(true)}
    />
  );
}
