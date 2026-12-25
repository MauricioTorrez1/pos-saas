'use client';

import { useState, useTransition } from 'react';

interface RemoveRoleButtonProps {
  action: () => Promise<{ error: string | null }>;
  name: string;
}

/** Removes a custom role after one confirmation. The core refuses it while people still have the role. */
export function RemoveRoleButton({ action, name }: RemoveRoleButtonProps) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function remove() {
    if (!window.confirm(`¿Borrar el rol «${name}»?`)) {
      return;
    }
    startTransition(async () => {
      const result = await action();
      setError(result.error);
    });
  }

  return (
    <>
      <button type="button" className="button button--quiet" onClick={remove} disabled={pending}>
        {pending ? 'Borrando…' : 'Borrar'}
      </button>
      {error && (
        <p className="field__error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}
