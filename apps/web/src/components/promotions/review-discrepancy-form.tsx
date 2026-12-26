'use client';

import { useId, useState, useTransition } from 'react';

interface ReviewDiscrepancyFormProps {
  /** Folio of the sale, for the accessible name of the button. */
  folio: number;
  review: (note: string) => Promise<{ error: string | null }>;
}

/** «Marcar como revisada» with an optional note; the core keeps who reviewed it and when. */
export function ReviewDiscrepancyForm({ folio, review }: ReviewDiscrepancyFormProps) {
  const [pending, startTransition] = useTransition();
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const noteId = useId();

  return (
    <form
      className="stack"
      onSubmit={(event) => {
        event.preventDefault();
        startTransition(async () => setError((await review(note)).error));
      }}
    >
      <div className="field">
        <label htmlFor={noteId}>Nota (opcional)</label>
        <input
          id={noteId}
          value={note}
          maxLength={500}
          onChange={(event) => setNote(event.target.value)}
          placeholder="Por ejemplo: se dio precio de mayoreo"
        />
      </div>
      <button type="submit" className="button" disabled={pending} aria-label={`Marcar como revisada la venta ${folio}`}>
        Marcar como revisada
      </button>
      {error && (
        <p className="field__error" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}
