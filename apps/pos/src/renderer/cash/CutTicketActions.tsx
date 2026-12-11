import { useEffect, useRef, useState, type ReactElement } from 'react';

import type { CutTicketApi, CutTicketPreview, PrintCutTicketResult } from '../../shared/cut-ticket';
import { Message, useAction } from '../ui/form-parts';
import { useWindowKeys } from '../ui/use-window-keys';

/**
 * Finds the bridge of the cut ticket that the preload script exposes. The register passes no prop for it so the screens
 * that never print a cut stay as they are; a test passes its own.
 *
 * @returns the bridge, or undefined where there is none, as in the tests of other screens
 */
export function windowCutTicketApi(): CutTicketApi | undefined {
  return typeof window === 'undefined' ? undefined : (window as unknown as { readonly cutTicket?: CutTicketApi }).cutTicket;
}

function describePrint(result: PrintCutTicketResult): string {
  switch (result.status) {
    case 'printed':
      return 'Ticket del corte impreso.';
    case 'no_printer':
      return 'No hay impresora de tickets configurada. Revisa la vista previa (F4) o guárdalo en PDF (F8).';
    case 'not_found':
      return 'No se encontró ese corte.';
    case 'failed':
      return `No se pudo imprimir: ${result.message}`;
  }
}

interface CutTicketActionsProps {
  readonly cutTicketApi: CutTicketApi;
  readonly cutId: string;
  /** Right after the cut: print or ask as the owner chose. From the list of past cuts it only offers. */
  readonly followsPolicy: boolean;
  readonly isPaused?: boolean;
}

/**
 * Prints the ticket of a cut, shows it as it prints, and saves it as a PDF (E1-69). Right after a cut it follows what the
 * owner chose: print it, ask, or only offer it.
 *
 * @param props.cutTicketApi bridge of the cut ticket
 * @param props.cutId the cut
 * @param props.followsPolicy whether the print setting applies, as right after the cut
 * @param props.isPaused while true, the keys are left alone
 * @returns the actions and, when asked, the preview
 */
export function CutTicketActions({ cutTicketApi, cutId, followsPolicy, isPaused = false }: CutTicketActionsProps): ReactElement {
  const [preview, setPreview] = useState<CutTicketPreview | null>(null);
  const [isAsking, setIsAsking] = useState(false);
  const [info, setInfo] = useState<string | null>(null);
  const { isBusy, message, setMessage, run } = useAction();
  const policyApplied = useRef<string | null>(null);

  const print = (): void =>
    run(async () => {
      setIsAsking(false);
      setInfo(describePrint(await cutTicketApi.print(cutId)));
    });

  useEffect(() => {
    setPreview(null);
    setInfo(null);
    setIsAsking(false);
    if (!followsPolicy || policyApplied.current === cutId) {
      return;
    }
    policyApplied.current = cutId;
    cutTicketApi.getSettings().then(
      (settings) => {
        if (settings.printPolicy === 'always') {
          print();
        } else if (settings.printPolicy === 'ask') {
          setIsAsking(true);
        }
      },
      () => setMessage('No se pudo leer cómo se imprime el ticket del corte.'),
    );
    // Only a new cut applies the policy again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cutId, followsPolicy]);

  const togglePreview = (): void => {
    if (preview !== null) {
      setPreview(null);
      return;
    }
    run(async () => {
      const lines = await cutTicketApi.preview(cutId);
      if (lines === null) {
        setMessage('No se encontró ese corte.');
      } else {
        setPreview(lines);
      }
    });
  };

  const savePdf = (): void =>
    run(async () => {
      const result = await cutTicketApi.savePdf(cutId);
      if (result.status === 'saved') {
        setInfo(`Ticket del corte guardado en ${result.path}`);
      } else if (result.status === 'failed') {
        setMessage(`No se pudo guardar el PDF: ${result.message}`);
      } else if (result.status === 'not_found') {
        setMessage('No se encontró ese corte.');
      }
    });

  useWindowKeys({ F2: print, F4: togglePreview, F8: savePdf }, isBusy || isPaused);

  return (
    <section className="cut-ticket" aria-label="Ticket del corte">
      {isAsking && (
        <p className="notice notice-info" role="status">
          ¿Imprimir el ticket del corte? Oprime F2.
        </p>
      )}
      {info !== null && (
        <p className="notice notice-info" role="status">
          {info}
        </p>
      )}
      <Message text={message} />
      <div className="payment-actions">
        <button type="button" className="button" tabIndex={-1} disabled={isBusy} onClick={togglePreview}>
          {preview === null ? 'Ver ticket' : 'Ocultar ticket'} <kbd>F4</kbd>
        </button>
        <button type="button" className="button" tabIndex={-1} disabled={isBusy} onClick={savePdf}>
          Guardar PDF <kbd>F8</kbd>
        </button>
        <button type="button" className={isAsking ? 'button button-primary' : 'button'} tabIndex={-1} disabled={isBusy} onClick={print}>
          Imprimir ticket del corte <kbd>F2</kbd>
        </button>
      </div>
      {preview !== null && (
        <figure className="ticket-preview cut-ticket-preview">
          <figcaption>{preview.showsProfit ? 'Así sale el ticket (completo, con utilidad)' : preview.isFull ? 'Así sale el ticket (completo, sin costo ni utilidad)' : 'Así sale el ticket (corto)'}</figcaption>
          <pre aria-label="Vista previa del ticket del corte" data-columns={preview.columns}>
            {preview.lines.join('\n')}
          </pre>
        </figure>
      )}
    </section>
  );
}
