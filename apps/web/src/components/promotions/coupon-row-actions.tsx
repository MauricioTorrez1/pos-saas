'use client';

import { useState, useTransition } from 'react';

interface CouponRowActionsProps {
  code: string;
  /** Pause a running or scheduled coupon, resume a paused one; an expired or unreadable one can only be archived. */
  toggle: 'pause' | 'resume' | null;
  setActive: (active: boolean) => Promise<{ error: string | null }>;
  archive: () => Promise<{ error: string | null }>;
}

/** Pause or resume, and archive one coupon. Archiving asks first, because no register can use it again. */
export function CouponRowActions({ code, toggle, setActive, archive }: CouponRowActionsProps) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function run(action: () => Promise<{ error: string | null }>) {
    startTransition(async () => setError((await action()).error));
  }

  function confirmArchive() {
    if (window.confirm(`¿Archivar el cupón ${code}? Ninguna caja podrá usarlo; las ventas que lo usaron lo conservan.`)) {
      run(archive);
    }
  }

  return (
    <div className="stack">
      <div className="form__row form__row--tight">
        {toggle && (
          <button type="button" className="button button--quiet" disabled={pending} onClick={() => run(() => setActive(toggle === 'resume'))} aria-label={`${toggle === 'pause' ? 'Pausar' : 'Reanudar'} ${code}`}>
            {toggle === 'pause' ? 'Pausar' : 'Reanudar'}
          </button>
        )}
        <button type="button" className="button button--danger" disabled={pending} onClick={confirmArchive} aria-label={`Archivar ${code}`}>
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
