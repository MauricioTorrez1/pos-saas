import type { ReactElement } from 'react';

interface MissingCostsButtonProps {
  /** Opens the walk-through of the products without cost. Without it, the notice shows no button. */
  readonly onReview: (() => void) | undefined;
}

/**
 * The button that every notice about products without cost carries (E1-76): it opens the walk-through that fills the cost
 * one by one, right where the owner sees that something is missing.
 *
 * @param props.onReview opens the walk-through
 * @returns the button, or nothing when the screen cannot open the walk-through
 */
export function MissingCostsButton({ onReview }: MissingCostsButtonProps): ReactElement | null {
  return onReview === undefined ? null : (
    <button type="button" className="button button-small button-warning notice-action" onClick={onReview}>
      Colocar costo
    </button>
  );
}
