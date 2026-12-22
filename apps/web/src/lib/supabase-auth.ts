/**
 * A small client of the Supabase Auth REST API (`/auth/v1`), used only on the server of the panel (ADR 0122).
 *
 * The panel talks to the API directly instead of through `@supabase/supabase-js`: every call is explicit (which
 * key, which bearer, whether the visitor's IP travels), nothing is kept in a storage of the library, and the
 * Playwright fake only needs the handful of endpoints listed here.
 */
import { decodeJwt } from 'jose';
import type { SupabaseAuthConfig } from './config';
import { extractIdentity } from './identity';
import type { MfaStep, Session } from './session';

const TIMEOUT_MS = 10_000;

/** A failed call. `code` is Supabase's `error_code` (or the OAuth `error`), never the user's input. */
export class SupabaseAuthError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(`Supabase Auth answered ${status} ${code}`);
  }
}

/** A factor of the user, as `GET /user` and the token answers list them. */
export interface AuthFactor {
  id: string;
  factor_type: string;
  status: 'verified' | 'unverified';
  friendly_name?: string;
}

/** The answer of every call that opens or renews a session. */
export interface AuthTokens {
  access_token: string;
  refresh_token: string;
  expires_in: number;
  user?: { id: string; factors?: AuthFactor[] | null };
}

/** A new TOTP factor, still unverified. */
export interface TotpEnrollment {
  id: string;
  /** SVG image of the QR code, as a `data:` URL. */
  qrCode: string;
  /** The same secret, for typing it by hand. */
  secret: string;
}

/** Per-request details that travel with a call. */
export interface CallContext {
  /** IP of the visitor, sent in `Sb-Forwarded-For` only when the secret key is configured. */
  clientIp?: string | null;
  /** Turnstile token from the form, when the CAPTCHA is on. */
  captchaToken?: string | null;
}

function endpoint(auth: SupabaseAuthConfig, path: string): URL {
  return new URL(`/auth/v1${path}`, auth.url);
}

function headers(auth: SupabaseAuthConfig, context: CallContext, accessToken?: string): Headers {
  const result = new Headers({ 'Content-Type': 'application/json', Accept: 'application/json' });
  // Supabase honours Sb-Forwarded-For only with a secret key; without one the publishable key goes alone.
  result.set('apikey', auth.secretKey ?? auth.publishableKey);
  if (auth.secretKey && context.clientIp) {
    result.set('Sb-Forwarded-For', context.clientIp);
  }
  if (accessToken) {
    result.set('Authorization', `Bearer ${accessToken}`);
  }
  return result;
}

function withCaptcha(body: Record<string, unknown>, context: CallContext): Record<string, unknown> {
  return context.captchaToken ? { ...body, gotrue_meta_security: { captcha_token: context.captchaToken } } : body;
}

async function errorOf(response: Response): Promise<SupabaseAuthError> {
  let code = 'unknown';
  try {
    const body = (await response.json()) as { error_code?: unknown; error?: unknown };
    const raw = body.error_code ?? body.error;
    if (typeof raw === 'string' && /^[a-z0-9_]{1,64}$/.test(raw)) {
      code = raw;
    }
  } catch {
    // Not JSON: the status alone is enough.
  }
  return new SupabaseAuthError(response.status, code);
}

async function call<T>(
  auth: SupabaseAuthConfig,
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
  path: string,
  options: { body?: Record<string, unknown>; accessToken?: string; context?: CallContext } = {},
): Promise<T> {
  const response = await fetch(endpoint(auth, path), {
    method,
    headers: headers(auth, options.context ?? {}, options.accessToken),
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    cache: 'no-store',
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok) {
    throw await errorOf(response);
  }
  const text = await response.text();
  return (text ? JSON.parse(text) : {}) as T;
}

/**
 * Signs in with e-mail and password (`POST /token?grant_type=password`).
 *
 * @throws {SupabaseAuthError} `invalid_credentials`, `email_not_confirmed`, `captcha_failed`, a rate limit...
 */
export function signInWithPassword(
  auth: SupabaseAuthConfig,
  email: string,
  password: string,
  context: CallContext,
): Promise<AuthTokens> {
  return call(auth, 'POST', '/token?grant_type=password', { body: withCaptcha({ email, password }, context), context });
}

/**
 * Trades a refresh token for a new pair (`POST /token?grant_type=refresh_token`). The old one stops working.
 *
 * @throws {SupabaseAuthError} When the refresh token was revoked, reused or the account lost its link (hook 403).
 */
export function refreshTokens(auth: SupabaseAuthConfig, refreshToken: string, context: CallContext): Promise<AuthTokens> {
  return call(auth, 'POST', '/token?grant_type=refresh_token', { body: { refresh_token: refreshToken }, context });
}

/**
 * Revokes the refresh tokens of this session only (`POST /logout?scope=local`).
 *
 * @throws {SupabaseAuthError} When the access token is no longer valid.
 */
export async function signOut(auth: SupabaseAuthConfig, accessToken: string): Promise<void> {
  await call(auth, 'POST', '/logout?scope=local', { accessToken });
}

/** Reads the factors of the signed-in user (`GET /user`). */
export async function listFactors(auth: SupabaseAuthConfig, accessToken: string): Promise<AuthFactor[]> {
  const user = await call<{ factors?: AuthFactor[] | null }>(auth, 'GET', '/user', { accessToken });
  return user.factors ?? [];
}

/** Removes a factor (`DELETE /factors/{id}`). Used to drop enrollments that were never verified. */
export async function unenrollFactor(auth: SupabaseAuthConfig, accessToken: string, factorId: string): Promise<void> {
  await call(auth, 'DELETE', `/factors/${encodeURIComponent(factorId)}`, { accessToken });
}

/**
 * Starts a TOTP enrollment (`POST /factors`).
 *
 * @param friendlyName - A label that must be unique among the user's factors.
 */
export async function enrollTotp(
  auth: SupabaseAuthConfig,
  accessToken: string,
  friendlyName: string,
): Promise<TotpEnrollment> {
  const answer = await call<{ id: string; totp: { qr_code: string; secret: string } }>(auth, 'POST', '/factors', {
    accessToken,
    body: { factor_type: 'totp', friendly_name: friendlyName },
  });
  return { id: answer.id, qrCode: answer.totp.qr_code, secret: answer.totp.secret };
}

/**
 * Proves a TOTP code: opens a challenge and verifies it (`POST /factors/{id}/challenge` and `/verify`).
 *
 * @returns A new session at `aal2`. The verification also turns an unverified factor into a verified one.
 * @throws {SupabaseAuthError} `mfa_verification_failed` for a wrong code, or a rate limit (15 per minute).
 */
export async function verifyTotp(
  auth: SupabaseAuthConfig,
  accessToken: string,
  factorId: string,
  code: string,
  context: CallContext,
): Promise<AuthTokens> {
  const id = encodeURIComponent(factorId);
  const challenge = await call<{ id: string }>(auth, 'POST', `/factors/${id}/challenge`, { accessToken, context });
  return call(auth, 'POST', `/factors/${id}/verify`, {
    accessToken,
    context,
    body: { challenge_id: challenge.id, code },
  });
}

/**
 * Sends the password-reset e-mail (`POST /recover`). Supabase answers the same whether or not the address exists.
 *
 * @param redirectTo - Where the link of the e-mail comes back; it must be on the allow list of Terraform.
 */
export async function requestPasswordReset(
  auth: SupabaseAuthConfig,
  email: string,
  redirectTo: URL,
  context: CallContext,
): Promise<void> {
  await call(auth, 'POST', `/recover?redirect_to=${encodeURIComponent(redirectTo.toString())}`, {
    body: withCaptcha({ email }, context),
    context,
  });
}

/** Kinds of e-mail link the panel accepts. */
export type EmailLinkType = 'recovery' | 'invite';

/**
 * Trades the token of an e-mail link for a session (`POST /verify` with `token_hash`).
 *
 * @throws {SupabaseAuthError} When the link was used, expired, or is not of that type.
 */
export function verifyEmailLink(
  auth: SupabaseAuthConfig,
  type: EmailLinkType,
  tokenHash: string,
  context: CallContext,
): Promise<AuthTokens> {
  return call(auth, 'POST', '/verify', { body: { type, token_hash: tokenHash }, context });
}

/**
 * Sets a new password for the signed-in user (`PUT /user`).
 *
 * @throws {SupabaseAuthError} `weak_password`, `same_password`, `insufficient_aal` or `reauthentication_needed`.
 */
export async function updatePassword(auth: SupabaseAuthConfig, accessToken: string, password: string): Promise<void> {
  await call(auth, 'PUT', '/user', { accessToken, body: { password } });
}

function claimText(claims: Record<string, unknown>, name: string): string | null {
  const value = claims[name];
  return typeof value === 'string' ? value : null;
}

/**
 * Decides which second-factor step a Supabase session still owes.
 *
 * @param aal - The `aal` claim of the access token.
 * @param userRole - The `user_role` claim the hook adds (only a hint for the screen; the core decides access).
 * @param hasVerifiedFactor - Whether the account already has a verified TOTP factor.
 */
export function mfaStepFor(aal: string | null, userRole: string | null, hasVerifiedFactor: boolean): MfaStep | null {
  if (aal === 'aal2') {
    return null;
  }
  if (hasVerifiedFactor) {
    return 'challenge';
  }
  return userRole === 'owner' ? 'enroll' : null;
}

/**
 * Builds the session the panel keeps from a token answer.
 *
 * @param tokens - The answer of Supabase.
 * @param nowSeconds - Current time in seconds since the epoch.
 * @param previous - The session being renewed, which keeps its start time and pending step data.
 * @param factors - The user's factors, when the answer does not carry them (a refresh).
 */
export function sessionFromTokens(
  tokens: AuthTokens,
  nowSeconds: number,
  previous?: Session,
  factors?: AuthFactor[],
): Session {
  const claims = decodeJwt(tokens.access_token) as Record<string, unknown>;
  const known = factors ?? tokens.user?.factors ?? [];
  const verified = known.find((factor) => factor.factor_type === 'totp' && factor.status === 'verified');
  const totpFactorId = verified?.id ?? previous?.totpFactorId;
  const mfa = mfaStepFor(claimText(claims, 'aal'), claimText(claims, 'user_role'), totpFactorId !== undefined);
  return {
    provider: 'supabase',
    accessToken: tokens.access_token,
    refreshToken: tokens.refresh_token,
    accessExpiresAt: nowSeconds + (Number.isFinite(tokens.expires_in) ? tokens.expires_in : 600),
    startedAt: previous?.startedAt ?? nowSeconds,
    lastActivityAt: nowSeconds,
    mfa,
    ...(totpFactorId ? { totpFactorId } : {}),
    ...(mfa && previous?.afterMfa ? { afterMfa: previous.afterMfa } : {}),
    ...extractIdentity(tokens.access_token),
  };
}

const IPV4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;
const IPV6 = /^[0-9a-f:]{2,39}$/i;

/**
 * Finds the visitor's IP in `X-Forwarded-For`, counting only the entries the trusted proxies wrote.
 *
 * Each proxy appends the address it saw, so the visitor is `hops` entries from the right. Entries further left
 * were sent by the visitor and could be anything, so they are never used.
 *
 * @param forwardedFor - The `X-Forwarded-For` header, if any.
 * @param hops - How many proxies in front of the panel append to the header.
 * @returns The IP, or `null` when there is none to trust or it is not a valid address.
 */
export function clientIpFrom(forwardedFor: string | null, hops: number): string | null {
  if (!forwardedFor || hops <= 0) {
    return null;
  }
  const entries = forwardedFor.split(',').map((entry) => entry.trim());
  const candidate = entries.length >= hops ? entries[entries.length - hops] : undefined;
  if (!candidate) {
    return null;
  }
  return IPV4.test(candidate) || (candidate.includes(':') && IPV6.test(candidate)) ? candidate : null;
}
