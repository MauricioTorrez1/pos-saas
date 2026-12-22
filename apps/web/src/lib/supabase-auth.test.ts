import { SignJWT } from 'jose';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SupabaseAuthConfig } from './config';
import {
  SupabaseAuthError,
  clientIpFrom,
  mfaStepFor,
  refreshTokens,
  sessionFromTokens,
  signInWithPassword,
  verifyTotp,
} from './supabase-auth';
import { TENANT_ID } from './test-support';

const auth: SupabaseAuthConfig = {
  provider: 'supabase',
  url: new URL('https://abcd.supabase.co'),
  publishableKey: 'sb_publishable_test',
  secretKey: null,
  turnstileSiteKey: null,
  trustedProxyHops: 1,
  pwnedPasswordsUrl: new URL('https://pwned.test'),
};

function token(claims: Record<string, unknown>): Promise<string> {
  return new SignJWT({ tenant_id: TENANT_ID, ...claims })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject('user-1')
    .setExpirationTime('10m')
    .sign(new TextEncoder().encode('test-only-key-test-only-key-test-only'));
}

function answerWith(status: number, body: unknown) {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify(body), { status }));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function sentRequest(fetchMock: ReturnType<typeof answerWith>, index = 0): { url: string; init: RequestInit } {
  const [url, init] = fetchMock.mock.calls[index] as unknown as [URL, RequestInit];
  return { url: url.toString(), init };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('calls to Supabase Auth', () => {
  it('signs in with the publishable key and no forwarded IP when there is no secret key', async () => {
    const fetchMock = answerWith(200, { access_token: 'a', refresh_token: 'r', expires_in: 600 });

    await signInWithPassword(auth, 'ana@example.com', 'pw', { clientIp: '203.0.113.7' });

    const { url, init } = sentRequest(fetchMock);
    const headers = new Headers(init.headers);
    expect(url).toBe('https://abcd.supabase.co/auth/v1/token?grant_type=password');
    expect(headers.get('apikey')).toBe('sb_publishable_test');
    expect(headers.has('Sb-Forwarded-For')).toBe(false);
    expect(JSON.parse(String(init.body))).toEqual({ email: 'ana@example.com', password: 'pw' });
  });

  it('forwards the visitor IP with the secret key, and sends the Turnstile token', async () => {
    const fetchMock = answerWith(200, { access_token: 'a', refresh_token: 'r', expires_in: 600 });

    await signInWithPassword({ ...auth, secretKey: 'sb_secret_x' }, 'ana@example.com', 'pw', {
      clientIp: '203.0.113.7',
      captchaToken: 'turnstile-token',
    });

    const { init } = sentRequest(fetchMock);
    const headers = new Headers(init.headers);
    expect(headers.get('apikey')).toBe('sb_secret_x');
    expect(headers.get('Sb-Forwarded-For')).toBe('203.0.113.7');
    expect(JSON.parse(String(init.body)).gotrue_meta_security).toEqual({ captcha_token: 'turnstile-token' });
  });

  it('turns an error answer into a typed error with Supabase code only', async () => {
    answerWith(400, { code: 400, error_code: 'invalid_credentials', msg: 'Invalid login credentials' });

    const failure = signInWithPassword(auth, 'ana@example.com', 'wrong', {});

    await expect(failure).rejects.toBeInstanceOf(SupabaseAuthError);
    await expect(failure).rejects.toMatchObject({ status: 400, code: 'invalid_credentials' });
  });

  it('reads the OAuth error of the token endpoint, and never a code with odd characters', async () => {
    answerWith(400, { error: 'invalid_grant' });
    await expect(refreshTokens(auth, 'r', {})).rejects.toMatchObject({ code: 'invalid_grant' });

    answerWith(400, { error_code: '<script>' });
    await expect(refreshTokens(auth, 'r', {})).rejects.toMatchObject({ code: 'unknown' });
  });

  it('verifies a TOTP code with a challenge first, sending the bearer token', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: 'challenge-1' }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ access_token: 'a2', refresh_token: 'r2', expires_in: 600 }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const tokens = await verifyTotp(auth, 'access-1', 'factor-1', '123456', {});

    expect(tokens.access_token).toBe('a2');
    const [challengeUrl, challengeInit] = fetchMock.mock.calls[0] as [URL, RequestInit];
    const [verifyUrl, verifyInit] = fetchMock.mock.calls[1] as [URL, RequestInit];
    expect(challengeUrl.toString()).toBe('https://abcd.supabase.co/auth/v1/factors/factor-1/challenge');
    expect(new Headers(challengeInit.headers).get('Authorization')).toBe('Bearer access-1');
    expect(verifyUrl.toString()).toBe('https://abcd.supabase.co/auth/v1/factors/factor-1/verify');
    expect(JSON.parse(String(verifyInit.body))).toEqual({ challenge_id: 'challenge-1', code: '123456' });
  });
});

describe('mfaStepFor', () => {
  it('lets an aal2 session through', () => {
    expect(mfaStepFor('aal2', 'owner', true)).toBeNull();
  });

  it('asks for the code when the account has a verified factor', () => {
    expect(mfaStepFor('aal1', 'manager', true)).toBe('challenge');
    expect(mfaStepFor('aal1', 'owner', true)).toBe('challenge');
  });

  it('makes an owner without a factor enroll one, since the core requires aal2 from an owner', () => {
    expect(mfaStepFor('aal1', 'owner', false)).toBe('enroll');
  });

  it('lets a manager or cashier without a factor in at aal1', () => {
    expect(mfaStepFor('aal1', 'manager', false)).toBeNull();
    expect(mfaStepFor('aal1', 'cashier', false)).toBeNull();
  });
});

describe('sessionFromTokens', () => {
  it('builds a session that owes the challenge for an owner with a factor at aal1', async () => {
    const accessToken = await token({ aal: 'aal1', user_role: 'owner' });

    const session = sessionFromTokens(
      {
        access_token: accessToken,
        refresh_token: 'r',
        expires_in: 600,
        user: { id: 'u', factors: [{ id: 'f-1', factor_type: 'totp', status: 'verified' }] },
      },
      1_000,
    );

    expect(session).toMatchObject({
      provider: 'supabase',
      tenantId: TENANT_ID,
      accessExpiresAt: 1_600,
      startedAt: 1_000,
      lastActivityAt: 1_000,
      mfa: 'challenge',
      totpFactorId: 'f-1',
    });
  });

  it('keeps the start time and the factor on a refresh, and drops the pending page once at aal2', async () => {
    const previous = sessionFromTokens(
      { access_token: await token({ aal: 'aal1', user_role: 'owner' }), refresh_token: 'r', expires_in: 600 },
      1_000,
    );
    const pending = { ...previous, totpFactorId: 'f-1', afterMfa: '/auth/new-password' };

    const renewed = sessionFromTokens(
      { access_token: await token({ aal: 'aal2', user_role: 'owner' }), refresh_token: 'r2', expires_in: 600 },
      2_000,
      pending,
    );

    expect(renewed).toMatchObject({ startedAt: 1_000, lastActivityAt: 2_000, mfa: null, totpFactorId: 'f-1' });
    expect(renewed.afterMfa).toBeUndefined();
  });
});

describe('clientIpFrom', () => {
  it('takes the address the trusted proxy appended, not what the visitor wrote', () => {
    expect(clientIpFrom('6.6.6.6, 203.0.113.7', 1)).toBe('203.0.113.7');
    expect(clientIpFrom('6.6.6.6, 203.0.113.7, 10.0.0.1', 2)).toBe('203.0.113.7');
  });

  it('accepts IPv6', () => {
    expect(clientIpFrom('2001:db8::1', 1)).toBe('2001:db8::1');
  });

  it('gives nothing without the header, with zero proxies, with too few entries or with garbage', () => {
    expect(clientIpFrom(null, 1)).toBeNull();
    expect(clientIpFrom('203.0.113.7', 0)).toBeNull();
    expect(clientIpFrom('203.0.113.7', 2)).toBeNull();
    expect(clientIpFrom('not-an-ip', 1)).toBeNull();
    expect(clientIpFrom('999.1.1.1', 1)).toBeNull();
  });
});
