'use client';

import { useState, useTransition } from 'react';

interface DeactivateUserButtonProps {
  action: () => Promise<{ error: string | null }>;
  displayName: string;
}

/** Deactivates a person after one confirmation. Their sales stay; they can no longer enter the panel (AUTH-05). */
export function DeactivateUserButton({ action, displayName }: DeactivateUserButtonProps) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function deactivate() {
    const question =
      `¿Dar de baja a «${displayName}»? Ya no podrá entrar al panel y su cuenta se borra. ` +
      'Sus ventas y movimientos se conservan.';
    if (!window.confirm(question)) {
      return;
    }
    startTransition(async () => {
      const result = await action();
      setError(result.error);
    });
  }

  return (
    <>
      <button type="button" className="button button--quiet" onClick={deactivate} disabled={pending}>
        {pending ? 'Dando de baja…' : 'Dar de baja'}
      </button>
      {error && (
        <p className="field__error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}
