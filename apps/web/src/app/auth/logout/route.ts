import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { revokeSession } from '@/lib/auth-session';
import { buildLogoutUrl } from '@/lib/oidc';
import { clearSession, readSession } from '@/lib/session-cookies';
import { callContext, getConfig } from '@/lib/server';

export const dynamic = 'force-dynamic';

/**
 * Ends the session here and in the identity provider. It answers POST only: a link or an image on another site
 * could otherwise sign the user out with a GET.
 *
 * With Supabase the refresh token is revoked on the server (`/logout`, scope local), because Supabase Free never
 * expires it on its own. With Keycloak the browser goes through its end-session endpoint (RP-initiated logout).
 */
export async function POST(): Promise<NextResponse> {
  const config = getConfig();
  const jar = await cookies();
  const session = await readSession(jar, config.sessionSecret, config.auth.provider);
  clearSession(jar);

  const home = new URL('/', config.baseUrl);
  if (!session) {
    return NextResponse.redirect(home, 303);
  }
  if (config.auth.provider === 'supabase') {
    await revokeSession(config, session, await callContext());
    return NextResponse.redirect(home, 303);
  }
  try {
    return NextResponse.redirect(await buildLogoutUrl(config, session.idToken ?? ''), 303);
  } catch (error) {
    // Keycloak is down: the local session is already gone, and its own idle timeout closes the rest.
    console.error('Logout in Keycloak failed', error instanceof Error ? error.message : error);
    return NextResponse.redirect(home, 303);
  }
}
