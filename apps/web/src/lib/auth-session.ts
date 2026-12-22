import type { PanelConfig } from './config';
import type { MfaStep, Session } from './session';
import { refreshTokens, sessionFromTokens, signOut, type CallContext } from './supabase-auth';

/** Page of the second-factor step a session still owes. */
export const MFA_PAGES: Record<MfaStep, string> = {
  challenge: '/auth/mfa',
  enroll: '/auth/mfa/enroll',
};

/**
 * Renews the access token with the refresh token (Supabase rotates it: the old one stops working).
 *
 * @param config - Settings of the panel.
 * @param session - Current session.
 * @param context - IP of the visitor, forwarded to Supabase.
 * @returns The renewed session; it keeps its start time.
 * @throws When Supabase refuses the refresh token.
 */
export async function renewSession(config: PanelConfig, session: Session, context: CallContext): Promise<Session> {
  const tokens = await refreshTokens(config.auth, session.refreshToken, context);
  return sessionFromTokens(tokens, Math.floor(Date.now() / 1000), session);
}

/**
 * Revokes the refresh token of a Supabase session, best effort. Supabase Free never expires refresh tokens on its
 * own, so a session the panel ends (sign-out, 12-hour or 1-hour limit) must be revoked or it would live on.
 *
 * An access token that already expired cannot call `/logout`, so it is renewed first.
 *
 * @returns `true` when Supabase confirmed the revocation.
 */
export async function revokeSession(config: PanelConfig, session: Session, context: CallContext): Promise<boolean> {
  try {
    let accessToken = session.accessToken;
    if (session.accessExpiresAt <= Math.floor(Date.now() / 1000) + 5) {
      accessToken = (await refreshTokens(config.auth, session.refreshToken, context)).access_token;
    }
    await signOut(config.auth, accessToken);
    return true;
  } catch (error) {
    // A refresh token that no longer works is already as good as revoked.
    console.error('Revoking the Supabase session failed', error instanceof Error ? error.message : error);
    return false;
  }
}
