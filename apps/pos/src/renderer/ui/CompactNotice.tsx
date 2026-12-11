import { useId, useState, type ReactElement, type ReactNode } from 'react';

/**
 * How loud a notice is. A critical one is a state the cashier must never miss (a past day being captured, a cash that
 * is not open), so it cannot be closed. A warning asks for something soon, and an info only tells.
 */
export type NoticeTone = 'critical' | 'warning' | 'info';

/** The button a notice offers, with the key that does the same. */
export interface NoticeAction {
  readonly label: string;
  readonly keyLabel?: string;
  readonly onClick: () => void;
}

interface CompactNoticeProps {
  readonly tone: NoticeTone;
  /** The name screen readers and tests find the notice by. */
  readonly label: string;
  /** The short sentence of the line. */
  readonly text: ReactNode;
  /** The rest of the explanation, shown after «ver más». */
  readonly details?: ReactNode;
  readonly action?: NoticeAction;
  /** A second, quieter button, such as «Recordarme más tarde» (E1-70). */
  readonly secondaryAction?: NoticeAction;
  /** Called when the cashier closes the notice. A critical notice ignores it: it stays until its state ends. */
  readonly onDismiss?: () => void;
}

/** The mark of each tone, readable without color. */
const TONE_ICON: Readonly<Record<NoticeTone, string>> = { critical: '!', warning: '!', info: 'i' };

/**
 * A notice of the register in one slim line (E1-67): an icon, a short sentence, the rest of the explanation behind
 * «ver más», a button and a way to close it. It never takes the screen from the sale. A critical notice shows its details
 * at once and cannot be closed.
 *
 * @param props.tone how loud the notice is; a critical one cannot be closed
 * @param props.label the accessible name of the notice
 * @param props.text the short sentence
 * @param props.details the rest of the explanation, behind «ver más» unless the notice is critical
 * @param props.action the button the notice offers
 * @param props.secondaryAction a second, quieter button
 * @param props.onDismiss called when the notice is closed
 * @returns the notice
 */
export function CompactNotice({ tone, label, text, details, action, secondaryAction, onDismiss }: CompactNoticeProps): ReactElement {
  const [isExpanded, setIsExpanded] = useState(false);
  const detailsId = useId();
  const isCritical = tone === 'critical';
  const canDismiss = !isCritical && onDismiss !== undefined;
  // A critical notice says everything at once: hiding half of «do not ring up today's sales here» would defeat it.
  const hasMore = details !== undefined && !isCritical;
  return (
    <div className="compact-notice" data-tone={tone} data-expanded={isExpanded} role="status" aria-label={label}>
      <span className="compact-notice-icon" aria-hidden="true">
        {TONE_ICON[tone]}
      </span>
      <p className="compact-notice-text">
        <strong>{text}</strong>
        {details !== undefined && (
          <span id={detailsId} className="compact-notice-details" hidden={hasMore && !isExpanded}>
            {' '}
            {details}
          </span>
        )}
      </p>
      {hasMore && (
        <button type="button" className="compact-notice-link" tabIndex={-1} aria-expanded={isExpanded} aria-controls={detailsId} onClick={() => setIsExpanded((was) => !was)}>
          {isExpanded ? 'ver menos' : 'ver más'}
        </button>
      )}
      {action !== undefined && (
        <button type="button" className="compact-notice-action" tabIndex={-1} onClick={action.onClick}>
          {action.label}
          {action.keyLabel !== undefined && <> <kbd>{action.keyLabel}</kbd></>}
        </button>
      )}
      {secondaryAction !== undefined && (
        <button type="button" className="compact-notice-link" tabIndex={-1} onClick={secondaryAction.onClick}>
          {secondaryAction.label}
        </button>
      )}
      {canDismiss && (
        <button type="button" className="compact-notice-close" tabIndex={-1} aria-label="Cerrar aviso" onClick={onDismiss}>
          ×
        </button>
      )}
    </div>
  );
}
