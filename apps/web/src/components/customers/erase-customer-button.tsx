'use client';

import { useState, useTransition } from 'react';

interface EraseCustomerButtonProps {
  action: () => Promise<{ error: string | null }>;
  customerName: string;
}

/** Erases the personal data of a customer after asking twice in one prompt. It cannot be undone (ADR 0088). */
export function EraseCustomerButton({ action, customerName }: EraseCustomerButtonProps) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function erase() {
    const question =
      `¿Borrar los datos personales de «${customerName}»? No se puede deshacer. ` +
      'Sus ventas se quedan con sus totales, pero sin nombre ni teléfono.';
    if (!window.confirm(question)) {
      return;
    }
    startTransition(async () => {
      const result = await action();
      setError(result.error);
    });
  }

  return (
    <div className="stack">
      <button type="button" className="button button--danger" onClick={erase} disabled={pending}>
        {pending ? 'Borrando…' : 'Borrar datos del cliente'}
      </button>
      {error && (
        <p className="field__error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
