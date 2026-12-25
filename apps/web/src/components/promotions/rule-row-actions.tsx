'use client';

import Link from 'next/link';
import { useState, useTransition } from 'react';

interface RuleRowActionsProps {
  id: string;
  name: string;
  /** Whether the panel can edit, pause and resume it; a rule of a later schema can only be archived. */
  editable: boolean;
  /** Whether the rule is running or scheduled (it can be paused) or paused (it can be resumed). Expired rules can neither. */
  toggle: 'pause' | 'resume' | null;
  setActive: (active: boolean) => Promise<{ error: string | null }>;
  archive: () => Promise<{ error: string | null }>;
}

/** Edit, pause or resume, and archive one promotion. Archiving asks first, because the registers stop applying it. */
export function RuleRowActions({ id, name, editable, toggle, setActive, archive }: RuleRowActionsProps) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function run(action: () => Promise<{ error: string | null }>) {
    startTransition(async () => setError((await action()).error));
  }

  function confirmArchive() {
    if (window.confirm(`¿Archivar «${name}»? Las cajas dejarán de aplicarla; las ventas pasadas la conservan.`)) {
      run(archive);
    }
  }

  return (
    <div className="stack">
      <div className="form__row form__row--tight">
        {editable && (
          <Link className="button button--quiet" href={`/promotions/${id}`} aria-label={`Editar ${name}`}>
            Editar
          </Link>
        )}
        {editable && toggle && (
          <button type="button" className="button button--quiet" disabled={pending} onClick={() => run(() => setActive(toggle === 'resume'))} aria-label={`${toggle === 'pause' ? 'Pausar' : 'Reanudar'} ${name}`}>
            {toggle === 'pause' ? 'Pausar' : 'Reanudar'}
          </button>
        )}
        <button type="button" className="button button--danger" disabled={pending} onClick={confirmArchive} aria-label={`Archivar ${name}`}>
          Archivar
        </button>
      </div>
      {error && (
        <p className="field__error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
