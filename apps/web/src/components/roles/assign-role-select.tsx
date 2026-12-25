'use client';

import { useState, useTransition, type ChangeEvent } from 'react';

/** One choice of the role select. */
export interface RoleOption {
  value: string;
  label: string;
}

interface AssignRoleSelectProps {
  action: (value: string) => Promise<{ error: string | null }>;
  displayName: string;
  value: string;
  options: readonly RoleOption[];
}

/**
 * The role of a person, changed in place (F4-07). The core answers 409 for the last owner, and the select goes back to
 * the role the person still has.
 */
export function AssignRoleSelect({ action, displayName, value, options }: AssignRoleSelectProps) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [current, setCurrent] = useState(value);

  function change(event: ChangeEvent<HTMLSelectElement>) {
    const next = event.target.value;
    const previous = current;
    setCurrent(next);
    startTransition(async () => {
      const result = await action(next);
      setError(result.error);
      if (result.error) {
        setCurrent(previous);
      }
    });
  }

  return (
    <>
      <select aria-label={`Rol de ${displayName}`} value={current} onChange={change} disabled={pending}>
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
      {error && (
        <p className="field__error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}
