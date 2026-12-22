'use server';

import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { MFA_PAGES } from '@/lib/auth-session';
import { authErrorState, invalidInput, type AuthFormState } from '@/lib/auth-messages';
import { supabaseOf } from '@/lib/config';
import { PASSWORD_PROBLEM_TEXT, passwordProblem } from '@/lib/password-policy';
import { checkPwnedPassword } from '@/lib/pwned-passwords';
import { callContext, getConfig, getPendingSession } from '@/lib/server';
import type { Session } from '@/lib/session';
import { writeSession } from '@/lib/session-cookies';
import {
  requestPasswordReset,
  sessionFromTokens,
  updatePassword,
  verifyEmailLink,
  verifyTotp,
  signInWithPassword,
  type AuthTokens,
  type EmailLinkType,
} from '@/lib/supabase-auth';

const EMAIL_PATTERN = /^[^\s@]{1,64}@[^\s@]{1,255}$/;
const TOTP_PATTERN = /^\d{6}$/;
const TOKEN_HASH_PATTERN = /^[A-Za-z0-9_-]{8,256}$/;
const NEW_PASSWORD_PAGE = '/auth/new-password';

function text(data: FormData, name: string): string {
  const value = data.get(name);
  return typeof value === 'string' ? value : '';
}

function captchaOf(data: FormData): string | null {
  return text(data, 'cf-turnstile-response') || null;
}

/** Only pages of this panel; never an address someone put in a form. */
function safeNext(path: string | undefined): string {
  return path && /^\/[a-z0-9/-]*$/i.test(path) && !path.startsWith('//') ? path : '/dashboard';
}

async function openSession(tokens: AuthTokens, previous?: Session): Promise<Session> {
  const config = getConfig();
  const session = sessionFromTokens(tokens, Math.floor(Date.now() / 1000), previous);
  await writeSession(await cookies(), session, config.sessionSecret, config.baseUrl);
  return session;
}

function nextPageOf(session: Session): string {
  return session.mfa ? MFA_PAGES[session.mfa] : safeNext(session.afterMfa);
}

/**
 * Signs in with e-mail and password. The password goes from this server to Supabase and is never stored; the
 * tokens stay in the sealed cookie. An account with a factor, or an owner without one, goes to that step next.
 */
export async function signInAction(_previous: AuthFormState, data: FormData): Promise<AuthFormState> {
  const auth = supabaseOf(getConfig());
  const email = text(data, 'email').trim().toLowerCase();
  const password = text(data, 'password');
  if (!EMAIL_PATTERN.test(email) || password.length === 0) {
    return invalidInput('Escribe tu correo y tu contraseña.');
  }
  let session: Session;
  try {
    const tokens = await signInWithPassword(auth, email, password, await callContext(captchaOf(data)));
    session = await openSession(tokens);
  } catch (error) {
    return authErrorState(error);
  }
  redirect(nextPageOf(session));
}

/**
 * Proves the six-digit code of the authenticator app. It finishes an enrollment (the factor id comes from the
 * enrollment page) or answers the challenge of a sign-in, and in both cases raises the session to `aal2`.
 */
export async function verifyTotpAction(_previous: AuthFormState, data: FormData): Promise<AuthFormState> {
  const auth = supabaseOf(getConfig());
  const pending = await getPendingSession();
  if (!pending) {
    redirect('/?error=login_required');
  }
  const code = text(data, 'code').replace(/\s/g, '');
  const factorId = text(data, 'factorId') || pending.totpFactorId;
  if (!TOTP_PATTERN.test(code)) {
    return invalidInput('Escribe los 6 números que muestra tu app.');
  }
  if (!factorId) {
    redirect(MFA_PAGES.enroll);
  }
  let session: Session;
  try {
    const tokens = await verifyTotp(auth, pending.accessToken, factorId, code, await callContext());
    // The verified factor is the one just proved, even when the answer does not list the user's factors.
    session = await openSession(
      { ...tokens, user: { id: tokens.user?.id ?? '', factors: [{ id: factorId, factor_type: 'totp', status: 'verified' }] } },
      { ...pending, totpFactorId: factorId },
    );
  } catch (error) {
    return authErrorState(error);
  }
  // The pending page (the new password after a reset link) was kept on the session that owed the code.
  redirect(session.mfa ? MFA_PAGES[session.mfa] : safeNext(pending.afterMfa));
}

/**
 * Sends the password-reset e-mail. The answer is the same whether the address has an account or not, so the
 * form cannot be used to find out who has one.
 */
export async function requestResetAction(_previous: AuthFormState, data: FormData): Promise<AuthFormState> {
  const config = getConfig();
  const email = text(data, 'email').trim().toLowerCase();
  if (!EMAIL_PATTERN.test(email)) {
    return invalidInput('Escribe el correo de tu cuenta.');
  }
  try {
    await requestPasswordReset(
      supabaseOf(config),
      email,
      new URL('/auth/confirm', config.baseUrl),
      await callContext(captchaOf(data)),
    );
  } catch (error) {
    const state = authErrorState(error);
    // A rate limit or a failed CAPTCHA is about the visitor, not the address, so it can be told.
    if (state.message && /Espera|persona/.test(state.message)) {
      return state;
    }
    console.error('Password reset request failed', error instanceof Error ? error.message : error);
  }
  return {
    message: 'Si ese correo tiene una cuenta, te llegará un enlace para elegir una contraseña nueva.',
    severity: 'ok',
  };
}

/**
 * Trades the token of an e-mail link (password reset or invitation) for a session, and sends the person to
 * choose a password. The page asks for a click first, because mail scanners open links and would spend the
 * single-use token.
 */
export async function confirmEmailLinkAction(_previous: AuthFormState, data: FormData): Promise<AuthFormState> {
  const auth = supabaseOf(getConfig());
  const type = text(data, 'type') as EmailLinkType;
  const tokenHash = text(data, 'tokenHash');
  if ((type !== 'recovery' && type !== 'invite') || !TOKEN_HASH_PATTERN.test(tokenHash)) {
    return invalidInput('El enlace no está completo. Ábrelo otra vez desde tu correo.');
  }
  let session: Session;
  try {
    const tokens = await verifyEmailLink(auth, type, tokenHash, await callContext());
    session = await openSession(tokens, {
      ...sessionFromTokens(tokens, Math.floor(Date.now() / 1000)),
      afterMfa: NEW_PASSWORD_PAGE,
    });
  } catch (error) {
    return authErrorState(error);
  }
  redirect(session.mfa ? MFA_PAGES[session.mfa] : NEW_PASSWORD_PAGE);
}

/**
 * Sets the password of the signed-in person: after an invitation, after a reset link, or to change it.
 * The rules are checked here first for a clear message; Supabase checks them again.
 */
export async function setPasswordAction(_previous: AuthFormState, data: FormData): Promise<AuthFormState> {
  const auth = supabaseOf(getConfig());
  const pending = await getPendingSession();
  if (!pending) {
    redirect('/?error=login_required');
  }
  if (pending.mfa) {
    redirect(MFA_PAGES[pending.mfa]);
  }
  const password = text(data, 'password');
  if (password !== text(data, 'confirm')) {
    return invalidInput('Las dos contraseñas no son iguales.');
  }
  const problem = passwordProblem(password);
  if (problem) {
    return invalidInput(PASSWORD_PROBLEM_TEXT[problem]);
  }
  const verdict = await checkPwnedPassword(password, auth.pwnedPasswordsUrl);
  if (verdict === 'leaked') {
    return invalidInput('Esa contraseña aparece en filtraciones conocidas de otros sitios. Elige otra que no uses en ningún lado.');
  }
  if (verdict === 'unknown') {
    // Fail open (ADR 0122): the policy still applies; only the fact is logged, never the password or its hash.
    console.warn('Pwned Passwords did not answer; the new password was accepted without that check');
  }
  try {
    await updatePassword(auth, pending.accessToken, password);
  } catch (error) {
    return authErrorState(error);
  }
  const config = getConfig();
  const { afterMfa: _done, ...session } = pending;
  await writeSession(await cookies(), session, config.sessionSecret, config.baseUrl);
  redirect('/dashboard');
}
