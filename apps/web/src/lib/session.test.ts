import { describe, expect, it } from 'vitest';
import {
  ACTIVITY_WRITE_INTERVAL_SECONDS,
  REFRESH_SKEW_SECONDS,
  SESSION_IDLE_SECONDS,
  SESSION_MAX_AGE_SECONDS,
  needsActivityWrite,
  needsRefresh,
  remainingLifetime,
  seal,
  sessionEnd,
  unseal,
  type Session,
} from './session';

const SECRET = 'a-test-secret-with-more-than-32-characters';

const session: Session = {
  accessToken: 'access',
  refreshToken: 'refresh',
  idToken: 'id',
  accessExpiresAt: 1_000_000,
  tenantId: '0192f3a4-7b1c-7e2d-8a3f-5c9d1e2b4a60',
  provider: 'keycloak',
  startedAt: 900_000,
  lastActivityAt: 900_000,
  mfa: null,
};

describe('seal and unseal', () => {
  it('round-trips a session', async () => {
    const sealed = await seal(session, SECRET, 60);

    expect(await unseal<Session>(sealed, SECRET)).toEqual(session);
  });

  it('does not leak the tokens in the cookie value', async () => {
    const sealed = await seal(session, SECRET, 60);

    expect(sealed).not.toContain('access');
    expect(Buffer.from(sealed.split('.')[3] ?? '', 'base64url').toString()).not.toContain('refresh');
  });

  it('returns null with another secret', async () => {
    const sealed = await seal(session, SECRET, 60);

    expect(await unseal<Session>(sealed, 'another-secret-with-more-than-32-chars')).toBeNull();
  });

  it('returns null for a tampered value', async () => {
    const sealed = await seal(session, SECRET, 60);
    const tampered = `${sealed.slice(0, -4)}AAAA`;

    expect(await unseal<Session>(tampered, SECRET)).toBeNull();
  });

  it('returns null for garbage', async () => {
    expect(await unseal<Session>('garbage', SECRET)).toBeNull();
  });
});

describe('needsRefresh', () => {
  it('is false while the token has more than the skew left', () => {
    expect(needsRefresh(session, session.accessExpiresAt - REFRESH_SKEW_SECONDS - 1)).toBe(false);
  });

  it('is true inside the skew window', () => {
    expect(needsRefresh(session, session.accessExpiresAt - REFRESH_SKEW_SECONDS)).toBe(true);
  });

  it('is true once the token expired', () => {
    expect(needsRefresh(session, session.accessExpiresAt + 10)).toBe(true);
  });
});

describe('session limits (ADR 0115)', () => {
  it('lives while under 12 hours and active within the last hour', () => {
    expect(sessionEnd(session, session.startedAt + SESSION_IDLE_SECONDS - 1)).toBeNull();
  });

  it('ends after 1 hour without a request', () => {
    expect(sessionEnd(session, session.lastActivityAt + SESSION_IDLE_SECONDS)).toBe('idle');
  });

  it('ends 12 hours after the sign-in even when it was used a minute ago', () => {
    const now = session.startedAt + SESSION_MAX_AGE_SECONDS;
    expect(sessionEnd({ ...session, lastActivityAt: now - 60 }, now)).toBe('max_age');
  });

  it('rewrites the activity mark at most once a minute', () => {
    expect(needsActivityWrite(session, session.lastActivityAt + ACTIVITY_WRITE_INTERVAL_SECONDS - 1)).toBe(false);
    expect(needsActivityWrite(session, session.lastActivityAt + ACTIVITY_WRITE_INTERVAL_SECONDS)).toBe(true);
  });

  it('never lets the cookie outlive the 12-hour limit', () => {
    expect(remainingLifetime(session, session.startedAt)).toBe(SESSION_MAX_AGE_SECONDS);
    expect(remainingLifetime(session, session.startedAt + SESSION_MAX_AGE_SECONDS - 100)).toBe(100);
    expect(remainingLifetime(session, session.startedAt + SESSION_MAX_AGE_SECONDS + 100)).toBe(1);
  });
});
