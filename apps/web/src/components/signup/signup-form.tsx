'use client';

import { useState, type FormEvent } from 'react';
import type { PortalResult, SolvedChallenge } from '@/lib/self-invoice/portal-api';
import { solveChallenge, type Challenge } from '@/lib/self-invoice/proof-of-work';
import {
  BUSINESS_TYPES,
  readSignupForm,
  signupProblemMessage,
  suggestSlug,
  type BusinessType,
  type SignupResult,
} from '@/lib/signup/signup';

/** The server actions the page calls; the page passes the real ones and tests pass fakes. */
export interface SignupActions {
  requestChallenge: () => Promise<PortalResult<Challenge>>;
  signUp: (
    idempotencyKey: string,
    values: Record<string, string>,
    trap: string,
    solved: SolvedChallenge,
  ) => Promise<PortalResult<SignupResult>>;
}

interface Props {
  actions: SignupActions;
  /** The UUIDv7 of this sign-up, chosen when the page opened. */
  idempotencyKey: string;
  /** Solves the bot challenge; tests pass a quick one. */
  solve?: (challenge: Challenge) => Promise<string>;
}

/**
 * The public sign-up form (F4-01, ADR 0156). The address of the business follows its name until the visitor edits it.
 * After a bot challenge solved in the browser, the business is created and the page says to check the e-mail; the
 * owner sets the password there and, on the first sign-in, the code of an authenticator app.
 */
export function SignupForm({ actions, idempotencyKey, solve = solveChallenge }: Props) {
  const [ownerName, setOwnerName] = useState('');
  const [email, setEmail] = useState('');
  const [businessName, setBusinessName] = useState('');
  const [slug, setSlug] = useState('');
  const [slugEdited, setSlugEdited] = useState(false);
  const [rfc, setRfc] = useState('');
  const [businessType, setBusinessType] = useState<BusinessType | ''>('');
  const [trap, setTrap] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [created, setCreated] = useState<{ email: string } | null>(null);

  function onBusinessName(value: string) {
    setBusinessName(value);
    if (!slugEdited) {
      setSlug(suggestSlug(value));
    }
  }

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setMessage(null);
    const values = { ownerName, email, businessName, slug, rfc, businessType };
    const read = readSignupForm(values);
    if ('problem' in read) {
      setMessage(read.problem);
      return;
    }
    try {
      setBusy('Verificando que no eres un robot…');
      const challenge = await actions.requestChallenge();
      if (!challenge.ok) {
        setMessage(signupProblemMessage(challenge.problem.code));
        return;
      }
      const solved = { challenge: challenge.value.challenge, solution: await solve(challenge.value) };
      setBusy('Creando tu negocio…');
      const result = await actions.signUp(idempotencyKey, values, trap, solved);
      if (!result.ok) {
        setMessage(signupProblemMessage(result.problem.code));
        return;
      }
      setCreated({ email: read.form.email });
    } finally {
      setBusy(null);
    }
  }

  if (created) {
    return (
      <section className="panel" aria-label="Negocio creado" role="status">
        <h2>¡Listo! Tu negocio ya existe</h2>
        <p>
          Te mandamos un correo a <strong>{created.email}</strong> con el enlace para crear tu contraseña.
        </p>
        <p>
          Al entrar por primera vez te pediremos el código de una app de autenticación (como Google Authenticator): así nadie
          más puede entrar como dueño aunque sepa tu contraseña.
        </p>
        <p className="field__hint">Después podrás elegir el giro, dar de alta tu caja y ver tu plan.</p>
      </section>
    );
  }

  return (
    <div className="stack">
      <form className="form" onSubmit={onSubmit} aria-label="Crear negocio" noValidate>
        <div className="form__row">
          <div className="field">
            <label htmlFor="signup-owner">Tu nombre</label>
            <input id="signup-owner" value={ownerName} autoComplete="name" onChange={(event) => setOwnerName(event.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="signup-email">Tu correo</label>
            <input
              id="signup-email"
              type="email"
              value={email}
              autoComplete="email"
              inputMode="email"
              onChange={(event) => setEmail(event.target.value)}
            />
            <span className="field__hint">Ahí te llega el enlace para crear tu contraseña.</span>
          </div>
        </div>
        <div className="form__row">
          <div className="field">
            <label htmlFor="signup-business">Nombre del negocio</label>
            <input
              id="signup-business"
              value={businessName}
              autoComplete="organization"
              onChange={(event) => onBusinessName(event.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="signup-slug">Dirección corta</label>
            <input
              id="signup-slug"
              value={slug}
              autoComplete="off"
              autoCapitalize="none"
              onChange={(event) => {
                setSlugEdited(true);
                setSlug(event.target.value.toLowerCase());
              }}
            />
            <span className="field__hint">Identifica a tu negocio. Minúsculas, números y guiones, como «ferreteria-torres».</span>
          </div>
        </div>
        <div className="field">
          <label htmlFor="signup-rfc">RFC (opcional)</label>
          <input
            id="signup-rfc"
            value={rfc}
            autoComplete="off"
            autoCapitalize="characters"
            onChange={(event) => setRfc(event.target.value.toUpperCase())}
          />
          <span className="field__hint">Lo necesitas para facturar. Lo puedes agregar después.</span>
        </div>
        <fieldset className="field">
          <legend>Giro del negocio</legend>
          {BUSINESS_TYPES.map((option) => (
            <label key={option.type} className="choice">
              <input
                type="radio"
                name="businessType"
                value={option.type}
                checked={businessType === option.type}
                onChange={() => setBusinessType(option.type)}
              />{' '}
              <span>
                <strong>{option.label}</strong> <span className="field__hint">{option.hint}</span>
              </span>
            </label>
          ))}
        </fieldset>
        <div className="visually-hidden" aria-hidden="true">
          <label htmlFor="signup-website">No llenes este campo</label>
          <input id="signup-website" tabIndex={-1} autoComplete="off" value={trap} onChange={(event) => setTrap(event.target.value)} />
        </div>
        <div className="form__actions">
          <button type="submit" className="button" disabled={busy !== null}>
            Crear mi negocio
          </button>
        </div>
      </form>

      {busy && (
        <p className="notice" role="status" aria-live="polite">
          {busy}
        </p>
      )}
      {message && (
        <p className="notice notice--danger" role="alert">
          {message}
        </p>
      )}
    </div>
  );
}
