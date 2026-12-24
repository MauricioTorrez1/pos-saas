/** What the minimum-margin form shows after saving: the basis points now in force, or why nothing changed. */
export interface MarginActionState {
  saved: number | null;
  error: string | null;
}

export const EMPTY_MARGIN_STATE: MarginActionState = { saved: null, error: null };
