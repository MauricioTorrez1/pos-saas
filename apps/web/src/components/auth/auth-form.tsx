'use client';

import Script from 'next/script';
import { useActionState, type ReactNode } from 'react';
import { EMPTY_AUTH_FORM, type AuthFormState } from '@/lib/auth-messages';

interface AuthFormProps {
  /** Server Action that handles the form. */
  action: (previous: AuthFormState, data: FormData) => Promise<AuthFormState>;
  /** Text of the submit button. */
  submitLabel: string;
  /** Public Turnstile site key; when present the form shows the CAPTCHA (ADR 0115). */
  turnstileSiteKey?: string | null;
  /** The fields of the form. */
  children: ReactNode;
}

/**
 * A sign-in, code or password form whose Server Action answers with a notice, or redirects on success.
 *
 * The values travel to the server of the panel and from there to Supabase; nothing is kept in the browser.
 */
export function AuthForm({ action, submitLabel, turnstileSiteKey, children }: AuthFormProps) {
  const [state, formAction, pending] = useActionState(action, EMPTY_AUTH_FORM);
  const noticeClass =
    state.severity === 'ok' ? 'notice notice--ok' : state.severity === 'danger' ? 'notice notice--danger' : 'notice';

  return (
    <form className="form" action={formAction} aria-busy={pending}>
      {children}
      {turnstileSiteKey && (
        <>
          <Script src="https://challenges.cloudflare.com/turnstile/v0/api.js" strategy="afterInteractive" />
          {/* Turnstile adds a hidden cf-turnstile-response field with its token to this form. */}
          <div className="cf-turnstile" data-sitekey={turnstileSiteKey} data-language="es" />
        </>
      )}
      {state.message && (
        <p className={noticeClass} role={state.severity === 'ok' ? 'status' : 'alert'}>
          {state.message}
        </p>
      )}
      <div className="form__actions">
        <button type="submit" className="button" disabled={pending}>
          {pending ? 'Un momento…' : submitLabel}
        </button>
      </div>
    </form>
  );
}

interface AuthFieldProps {
  name: string;
  label: string;
  type?: 'email' | 'password' | 'text';
  autoComplete: string;
  hint?: string;
  inputMode?: 'numeric';
  pattern?: string;
  maxLength?: number;
}

/** One labelled input of an {@link AuthForm}. */
export function AuthField({ name, label, type = 'text', autoComplete, hint, inputMode, pattern, maxLength }: AuthFieldProps) {
  return (
    <div className="field">
      <label htmlFor={name}>{label}</label>
      <input
        id={name}
        name={name}
        type={type}
        autoComplete={autoComplete}
        inputMode={inputMode}
        pattern={pattern}
        maxLength={maxLength}
        required
        aria-describedby={hint ? `${name}-hint` : undefined}
      />
      {hint && (
        <p id={`${name}-hint`} className="field__hint">
          {hint}
        </p>
      )}
    </div>
  );
}

/** The frame of every authentication page: the same card as the home page. */
export function AuthCard({ title, lead, children }: { title: string; lead?: string; children: ReactNode }) {
  return (
    <main className="home">
      <section className="home__card" aria-labelledby="auth-title">
        <h1 id="auth-title" className="home__title">
          {title}
        </h1>
        {lead && <p className="home__lead">{lead}</p>}
        {children}
      </section>
    </main>
  );
}
