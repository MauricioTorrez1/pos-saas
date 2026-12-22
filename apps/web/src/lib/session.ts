import { EncryptJWT, jwtDecrypt } from 'jose';

/**
 * What a Supabase session still owes before it may enter the panel (ADR 0122):
 * - `challenge`: the account has a TOTP factor and the token is only `aal1`;
 * - `enroll`: an owner without a factor, who must add one (the core answers 403 `mfa_required` otherwise).
 */
export type MfaStep = 'challenge' | 'enroll';

/** What the panel keeps about a signed-in user. It lives only inside an encrypted, HttpOnly cookie. */
export interface Session {
  /** Who issued the tokens. A cookie of the other provider is ignored. */
  provider: 'keycloak' | 'supabase';
  accessToken: string;
  refreshToken: string;
  /** Needed to close the session in Keycloak without asking the user again. Supabase has none. */
  idToken?: string;
  /** Moment the access token expires, in seconds since the epoch. */
  accessExpiresAt: number;
  tenantId: string | null;
  /** Moment of the sign-in, in seconds since the epoch. The session ends {@link SESSION_MAX_AGE_SECONDS} later. */
  startedAt: number;
  /** Last request seen, in seconds since the epoch. The session ends after {@link SESSION_IDLE_SECONDS} without one. */
  lastActivityAt: number;
  /** The second-factor step still due, or `null` when the session may use the panel. */
  mfa: MfaStep | null;
  /** Verified TOTP factor to challenge (Supabase only). */
  totpFactorId?: string;
  /** Where to go once the second factor is done, for example the new-password page after a recovery link. */
  afterMfa?: string;
}

/** Longest a session lives from the sign-in, whatever the identity provider says (ADR 0115). */
export const SESSION_MAX_AGE_SECONDS = 12 * 60 * 60;

/** Longest a session lives without a request (ADR 0115). Supabase Free has no idle timeout of its own. */
export const SESSION_IDLE_SECONDS = 60 * 60;

/** The activity mark is rewritten at most this often, so not every request re-encrypts the cookie. */
export const ACTIVITY_WRITE_INTERVAL_SECONDS = 60;

/** Seconds before expiry at which the panel asks Keycloak for a new access token. */
export const REFRESH_SKEW_SECONDS = 30;

/** Why a session can no longer be used, or `null` while it is alive. */
export type SessionEnd = 'max_age' | 'idle' | null;

/**
 * Tells whether a session passed its 12-hour limit or its 1-hour idle limit.
 *
 * @param session - Current session.
 * @param nowSeconds - Current time in seconds since the epoch.
 * @returns The limit it passed, or `null` while it is alive.
 */
export function sessionEnd(session: Session, nowSeconds: number): SessionEnd {
  if (nowSeconds - session.startedAt >= SESSION_MAX_AGE_SECONDS) {
    return 'max_age';
  }
  if (nowSeconds - session.lastActivityAt >= SESSION_IDLE_SECONDS) {
    return 'idle';
  }
  return null;
}

/**
 * Tells whether the activity mark is old enough to be written again.
 *
 * @param session - Current session.
 * @param nowSeconds - Current time in seconds since the epoch.
 */
export function needsActivityWrite(session: Session, nowSeconds: number): boolean {
  return nowSeconds - session.lastActivityAt >= ACTIVITY_WRITE_INTERVAL_SECONDS;
}

/**
 * Seconds the cookie may still live: never past the 12-hour limit of the session.
 *
 * @param session - Current session.
 * @param nowSeconds - Current time in seconds since the epoch.
 */
export function remainingLifetime(session: Session, nowSeconds: number): number {
  return Math.max(1, session.startedAt + SESSION_MAX_AGE_SECONDS - nowSeconds);
}

async function deriveKey(secret: string): Promise<Uint8Array> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(secret));
  return new Uint8Array(digest);
}

/**
 * Encrypts a value into a compact JWE (authenticated encryption, AES-256-GCM).
 *
 * @param payload - Any JSON-serializable object.
 * @param secret - Application secret; a 256-bit key is derived from it.
 * @param maxAgeSeconds - Lifetime written inside the token.
 * @returns The sealed string, safe to put in a cookie.
 */
export async function seal<T extends object>(payload: T, secret: string, maxAgeSeconds: number): Promise<string> {
  return new EncryptJWT({ data: payload })
    .setProtectedHeader({ alg: 'dir', enc: 'A256GCM' })
    .setIssuedAt()
    .setExpirationTime(`${maxAgeSeconds}s`)
    .encrypt(await deriveKey(secret));
}

/**
 * Decrypts a value sealed with {@link seal}.
 *
 * @param token - The sealed string from the cookie.
 * @param secret - The same secret used to seal it.
 * @returns The original object, or `null` if the token is tampered with, expired, or sealed with another secret.
 */
export async function unseal<T extends object>(token: string, secret: string): Promise<T | null> {
  try {
    const { payload } = await jwtDecrypt(token, await deriveKey(secret));
    return (payload.data as T | undefined) ?? null;
  } catch {
    return null;
  }
}

/**
 * Tells whether the access token expired or is about to.
 *
 * @param session - Current session.
 * @param nowSeconds - Current time in seconds since the epoch.
 */
export function needsRefresh(session: Session, nowSeconds: number): boolean {
  return session.accessExpiresAt - REFRESH_SKEW_SECONDS <= nowSeconds;
}
