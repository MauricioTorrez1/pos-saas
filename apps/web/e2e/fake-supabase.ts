/**
 * A stand-in for the Supabase Auth endpoints the panel calls (ADR 0115, ADR 0122), for the Playwright tests only.
 *
 * It signs ES256 tokens shaped like Supabase's (issuer `<origin>/auth/v1`, audience `authenticated`, `aal`,
 * `session_id`, plus the `tenant_id` and `user_role` the hook adds), rotates single-use refresh tokens, and
 * implements TOTP with one fixed valid code so the tests stay deterministic. It also records the `apikey` and
 * `Sb-Forwarded-For` headers it receives.
 */
import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { SignJWT, exportJWK, generateKeyPair, jwtVerify, type JWTPayload } from 'jose';

/** The only code the fake authenticator accepts. */
export const VALID_TOTP_CODE = '123456';

/** The e-mail and password of the account the tests sign in with. */
export const TEST_EMAIL = 'duena@example.com';
export const TEST_PASSWORD = 'Correcta-Contrasena-1!';

/** The token of the reset link the tests open. */
export const RECOVERY_TOKEN_HASH = 'recovery-token-hash-0001';

/** What the fake needs from the server around it. */
export interface SupabaseIo {
  send: (status: number, body?: unknown) => void;
  readBody: () => Promise<string>;
  /** Role the hook would put in `user_role`, from the persona of the test. */
  userRole: () => string | null;
  /** Business the hook would put in `tenant_id`, or `null` for an unlinked account. */
  tenantId: () => string | null;
  /** Lifetime of the access tokens of a sign-in. */
  loginTtl: () => number;
  /** Lifetime of the access tokens of a refresh. */
  accessTtl: () => number;
}

interface Factor {
  id: string;
  status: 'verified' | 'unverified';
  friendly_name: string;
}

interface Account {
  id: string;
  password: string;
  factors: Factor[];
}

interface RefreshEntry {
  aal: 'aal1' | 'aal2';
  sessionId: string;
  /** When it was spent. Supabase still accepts it for 10 s (the reuse interval), for parallel requests. */
  usedAt?: number;
}

const REUSE_INTERVAL_MS = 10_000;

const origin = (): string => `http://127.0.0.1:${process.env.FAKE_SERVICES_PORT ?? 4017}`;
const issuer = (): string => `${origin()}/auth/v1`;

const { publicKey, privateKey } = await generateKeyPair('ES256');
/** The JWKS of the fake, like `/auth/v1/.well-known/jwks.json`. */
export const supabaseJwk = { ...(await exportJWK(publicKey)), kid: 'fake-es256', alg: 'ES256', use: 'sig' };

let account: Account;
let refreshTokens = new Map<string, RefreshEntry>();
let stats = emptyStats();

function emptyStats() {
  return {
    signIns: 0,
    refreshes: 0,
    logouts: 0,
    recoveries: 0,
    passwordUpdates: 0,
    verifiedCodes: 0,
    enrollments: 0,
    lastApikey: null as string | null,
    lastForwardedFor: null as string | null,
  };
}

/**
 * Forgets every session and puts the test account back as it started.
 *
 * @param withFactor - Whether the account already has a verified TOTP factor.
 */
export function resetSupabase(withFactor = false): void {
  account = {
    id: '0192f3a4-0000-7000-8000-00000000a001',
    password: TEST_PASSWORD,
    factors: withFactor ? [{ id: randomUUID(), status: 'verified', friendly_name: 'Autenticador 1' }] : [],
  };
  refreshTokens = new Map();
  stats = emptyStats();
}

resetSupabase();

/** What the tests read from `GET /__stats`. */
export function supabaseStats() {
  const alive = [...refreshTokens.values()].filter((entry) => entry.usedAt === undefined).length;
  return { ...stats, refreshTokensAlive: alive, factors: account.factors.length };
}

/**
 * Checks a Supabase access token signed by this fake.
 *
 * @returns Its claims, or `null` when it is not valid.
 */
export async function verifySupabaseToken(bearer: string | undefined): Promise<JWTPayload | null> {
  try {
    const { payload } = await jwtVerify(bearer ?? '', publicKey, { issuer: issuer(), audience: 'authenticated' });
    return payload.role === 'authenticated' ? payload : null;
  } catch {
    return null;
  }
}

async function issue(io: SupabaseIo, aal: 'aal1' | 'aal2', sessionId: string = randomUUID(), ttl = io.loginTtl()) {
  const tenantId = io.tenantId();
  const claims: Record<string, unknown> = { role: 'authenticated', aal, session_id: sessionId, email: TEST_EMAIL };
  if (tenantId) {
    claims.tenant_id = tenantId;
    claims.user_role = io.userRole();
  }
  const accessToken = await new SignJWT(claims)
    .setProtectedHeader({ alg: 'ES256', kid: 'fake-es256' })
    .setIssuer(issuer())
    .setSubject(account.id)
    .setAudience('authenticated')
    .setIssuedAt()
    .setExpirationTime(`${ttl}s`)
    .sign(privateKey);
  const refreshToken = randomUUID();
  refreshTokens.set(refreshToken, { aal, sessionId });
  return {
    access_token: accessToken,
    refresh_token: refreshToken,
    token_type: 'bearer',
    expires_in: ttl,
    user: { id: account.id, factors: account.factors.map(({ id, status, friendly_name }) => ({ id, status, friendly_name, factor_type: 'totp' })) },
  };
}

function error(io: SupabaseIo, status: number, code: string): void {
  io.send(status, { code: status, error_code: code, msg: code });
}

async function bearerOf(request: IncomingMessage): Promise<JWTPayload | null> {
  return verifySupabaseToken(request.headers.authorization?.replace(/^Bearer /, ''));
}

/**
 * Answers a request under `/auth/v1`, if it is one.
 *
 * @returns `true` when the request was handled.
 */
export async function handleSupabase(request: IncomingMessage, url: URL, io: SupabaseIo): Promise<boolean> {
  if (!url.pathname.startsWith('/auth/v1/')) {
    return false;
  }
  stats.lastApikey = String(request.headers.apikey ?? '');
  stats.lastForwardedFor = (request.headers['sb-forwarded-for'] as string | undefined) ?? null;
  const path = url.pathname.slice('/auth/v1'.length);
  const method = request.method ?? 'GET';
  const body = method === 'GET' || method === 'DELETE' ? {} : (JSON.parse((await io.readBody()) || '{}') as Record<string, string>);

  if (path === '/.well-known/jwks.json') {
    io.send(200, { keys: [supabaseJwk] });
    return true;
  }
  if (path === '/token' && url.searchParams.get('grant_type') === 'password') {
    if (body.email !== TEST_EMAIL || body.password !== account.password) {
      error(io, 400, 'invalid_credentials');
      return true;
    }
    if (!io.tenantId()) {
      // The hook refuses an account without a link (ADR 0118).
      error(io, 403, 'unexpected_failure');
      return true;
    }
    stats.signIns += 1;
    io.send(200, await issue(io, 'aal1'));
    return true;
  }
  if (path === '/token' && url.searchParams.get('grant_type') === 'refresh_token') {
    const entry = refreshTokens.get(body.refresh_token ?? '');
    const reusedTooLate = entry?.usedAt !== undefined && Date.now() - entry.usedAt > REUSE_INTERVAL_MS;
    if (!entry || reusedTooLate || !io.tenantId()) {
      io.send(400, { error: 'invalid_grant', error_code: 'refresh_token_not_found' });
      return true;
    }
    entry.usedAt ??= Date.now();
    stats.refreshes += 1;
    io.send(200, await issue(io, entry.aal, entry.sessionId, io.accessTtl()));
    return true;
  }
  if (path === '/recover' && method === 'POST') {
    stats.recoveries += 1;
    io.send(200, {});
    return true;
  }
  if (path === '/verify' && method === 'POST') {
    if (body.type !== 'recovery' || body.token_hash !== RECOVERY_TOKEN_HASH) {
      error(io, 403, 'otp_expired');
      return true;
    }
    io.send(200, await issue(io, 'aal1'));
    return true;
  }

  const caller = await bearerOf(request);
  if (!caller) {
    error(io, 401, 'bad_jwt');
    return true;
  }
  if (path === '/logout' && method === 'POST') {
    stats.logouts += 1;
    for (const [token, entry] of refreshTokens) {
      if (entry.sessionId === caller.session_id) {
        refreshTokens.delete(token);
      }
    }
    io.send(204);
    return true;
  }
  if (path === '/user' && method === 'GET') {
    io.send(200, { id: account.id, factors: account.factors.map((factor) => ({ ...factor, factor_type: 'totp' })) });
    return true;
  }
  if (path === '/user' && method === 'PUT') {
    if (account.factors.some((factor) => factor.status === 'verified') && caller.aal !== 'aal2') {
      error(io, 403, 'insufficient_aal');
      return true;
    }
    if (body.password === account.password) {
      error(io, 422, 'same_password');
      return true;
    }
    account.password = body.password ?? '';
    stats.passwordUpdates += 1;
    io.send(200, { id: account.id });
    return true;
  }
  if (path === '/factors' && method === 'POST') {
    const factor: Factor = { id: randomUUID(), status: 'unverified', friendly_name: body.friendly_name ?? '' };
    account.factors.push(factor);
    stats.enrollments += 1;
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>';
    io.send(200, {
      id: factor.id,
      type: 'totp',
      totp: { qr_code: `data:image/svg+xml;utf-8,${encodeURIComponent(svg)}`, secret: 'JBSWY3DPEHPK3PXP', uri: 'otpauth://totp/fake' },
    });
    return true;
  }
  const factorMatch = /^\/factors\/([^/]+)(\/challenge|\/verify)?$/.exec(path);
  const factor = account.factors.find((candidate) => candidate.id === factorMatch?.[1]);
  if (factorMatch && !factor) {
    error(io, 404, 'mfa_factor_not_found');
    return true;
  }
  if (factor && method === 'DELETE' && !factorMatch?.[2]) {
    account.factors = account.factors.filter((candidate) => candidate.id !== factor.id);
    io.send(200, { id: factor.id });
    return true;
  }
  if (factor && factorMatch?.[2] === '/challenge') {
    io.send(200, { id: randomUUID(), type: 'totp', expires_at: Math.floor(Date.now() / 1000) + 300 });
    return true;
  }
  if (factor && factorMatch?.[2] === '/verify') {
    if (body.code !== VALID_TOTP_CODE) {
      error(io, 422, 'mfa_verification_failed');
      return true;
    }
    factor.status = 'verified';
    stats.verifiedCodes += 1;
    // Verifying raises this session to aal2; its older refresh tokens stop working, like a new session.
    for (const [token, entry] of refreshTokens) {
      if (entry.sessionId === caller.session_id) {
        refreshTokens.delete(token);
      }
    }
    io.send(200, await issue(io, 'aal2', String(caller.session_id)));
    return true;
  }
  error(io, 404, 'not_found');
  return true;
}
