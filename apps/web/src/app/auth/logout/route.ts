import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { revokeSession } from '@/lib/auth-session';
import { clearSession, readSession } from '@/lib/session-cookies';
import { callContext, getConfig } from '@/lib/server';

export const dynamic = 'force-dynamic';

/**
 * Ends the session. It answers POST only: a link or an image on another site could otherwise sign the user out
 * with a GET. The refresh token is revoked in Supabase (`/logout`, scope local), because Supabase Free never
 * expires it on its own.
 */
export async function POST(): Promise<NextResponse> {
  const config = getConfig();
  const jar = await cookies();
  const session = await readSession(jar, config.sessionSecret);
  clearSession(jar);
  if (session) {
    await revokeSession(config, session, await callContext());
  }
  return NextResponse.redirect(new URL('/', config.baseUrl), 303);
}
