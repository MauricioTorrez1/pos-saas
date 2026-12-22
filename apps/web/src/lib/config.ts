/**
 * Identity provider of this deployment. It mirrors `core.auth.provider` of the core (ADR 0118): one issuer per
 * deployment, never both. Keycloak stays for local development and CI until AUTH-06 removes it.
 */
export type AuthProvider = 'keycloak' | 'supabase';

/** Settings of the Keycloak realm (ADR 0039, ADR 0044). */
export interface KeycloakAuthConfig {
  provider: 'keycloak';
  /** Issuer URL of the Keycloak realm, for example `http://localhost:8180/realms/pos`. */
  issuerUrl: URL;
  /** OIDC client id. It is a public client: no secret exists (ADR 0039). */
  clientId: string;
}

/** Settings of Supabase Auth (ADR 0115, ADR 0122). Every call to it leaves from the server of the panel. */
export interface SupabaseAuthConfig {
  provider: 'supabase';
  /** Base of the project, for example `https://<ref>.supabase.co`. Auth lives under `/auth/v1`. */
  url: URL;
  /** Publishable key (`sb_publishable_...`). It identifies the project, it grants nothing on its own. */
  publishableKey: string;
  /**
   * Secret key (`sb_secret_...`) used only to forward the visitor's IP in `Sb-Forwarded-For`, which Supabase
   * honours only with a secret key. `null` sends the publishable key and no IP, so every visitor shares the
   * panel's IP in the rate limits.
   */
  secretKey: string | null;
  /** Public site key of Cloudflare Turnstile. `null` shows no CAPTCHA (Supabase must have it off too). */
  turnstileSiteKey: string | null;
  /**
   * How many proxies in front of the panel append to `X-Forwarded-For`. The visitor is that many entries from the
   * right; anything further left was written by the visitor and is not trusted. `0` never forwards an IP.
   */
  trustedProxyHops: number;
  /**
   * Base of the Pwned Passwords range API (AUTH-05). Only the first five characters of a password's SHA-1 travel
   * there. Tests point it at a fake.
   */
  pwnedPasswordsUrl: URL;
}

/** Address of the public Pwned Passwords range API. */
export const PWNED_PASSWORDS_URL = 'https://api.pwnedpasswords.com';

/** Settings of the panel, read once from environment variables (see `.env.example`). */
export interface PanelConfig {
  /** Who signs people in. */
  auth: KeycloakAuthConfig | SupabaseAuthConfig;
  /** Public address of the panel. It builds the redirect and logout URLs. */
  baseUrl: URL;
  /** Address of the Spring Boot core, called only from the server. */
  coreApiUrl: URL;
  /** Secret that encrypts the session cookie. */
  sessionSecret: string;
  /** Address of the analytics service, which reads catalog photos (E1-53). `null` hides that screen's button. */
  analyticsApiUrl: URL | null;
}

/** Thrown when a required setting is missing or malformed. The message never includes a value. */
export class ConfigError extends Error {}

const MIN_SECRET_LENGTH = 32;
const MAX_PROXY_HOPS = 5;

function requireUrl(env: NodeJS.ProcessEnv, name: string): URL {
  const raw = env[name];
  if (!raw) {
    throw new ConfigError(`${name} is not set`);
  }
  try {
    return new URL(raw);
  } catch {
    throw new ConfigError(`${name} is not a valid URL`);
  }
}

function requireText(env: NodeJS.ProcessEnv, name: string): string {
  const raw = env[name]?.trim();
  if (!raw) {
    throw new ConfigError(`${name} is not set`);
  }
  return raw;
}

function readProvider(env: NodeJS.ProcessEnv): AuthProvider {
  const raw = env.PANEL_AUTH_PROVIDER?.trim() || 'keycloak';
  if (raw !== 'keycloak' && raw !== 'supabase') {
    // A typo must not fall back to another issuer silently, as in the core.
    throw new ConfigError('PANEL_AUTH_PROVIDER must be keycloak or supabase');
  }
  return raw;
}

function readProxyHops(env: NodeJS.ProcessEnv): number {
  const raw = env.PANEL_TRUSTED_PROXY_HOPS?.trim() || '1';
  const hops = Number(raw);
  if (!Number.isInteger(hops) || hops < 0 || hops > MAX_PROXY_HOPS) {
    throw new ConfigError(`PANEL_TRUSTED_PROXY_HOPS must be a whole number from 0 to ${MAX_PROXY_HOPS}`);
  }
  return hops;
}

function loadSupabase(env: NodeJS.ProcessEnv): SupabaseAuthConfig {
  const url = requireUrl(env, 'PANEL_SUPABASE_URL');
  if (url.protocol !== 'https:' && url.hostname !== '127.0.0.1' && url.hostname !== 'localhost') {
    throw new ConfigError('PANEL_SUPABASE_URL must use https outside this machine');
  }
  const secretKey = env.PANEL_SUPABASE_SECRET_KEY?.trim() || null;
  if (secretKey !== null && !secretKey.startsWith('sb_secret_')) {
    // A legacy service_role JWT is not honoured for Sb-Forwarded-For, and would be a far broader key to hold.
    throw new ConfigError('PANEL_SUPABASE_SECRET_KEY must be a secret key (sb_secret_...)');
  }
  return {
    provider: 'supabase',
    url,
    publishableKey: requireText(env, 'PANEL_SUPABASE_PUBLISHABLE_KEY'),
    secretKey,
    turnstileSiteKey: env.PANEL_TURNSTILE_SITE_KEY?.trim() || null,
    trustedProxyHops: readProxyHops(env),
    pwnedPasswordsUrl: env.PANEL_PWNED_PASSWORDS_URL
      ? requireUrl(env, 'PANEL_PWNED_PASSWORDS_URL')
      : new URL(PWNED_PASSWORDS_URL),
  };
}

function loadKeycloak(env: NodeJS.ProcessEnv): KeycloakAuthConfig {
  return {
    provider: 'keycloak',
    issuerUrl: requireUrl(env, 'PANEL_OIDC_ISSUER_URL'),
    clientId: env.PANEL_OIDC_CLIENT_ID || 'pos-panel',
  };
}

/**
 * Reads and validates the panel settings.
 *
 * @param env - Source of the variables. Defaults to `process.env`; tests pass their own object.
 * @returns The validated settings.
 * @throws {ConfigError} If a variable is missing, malformed, or the session secret is too short.
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): PanelConfig {
  const sessionSecret = env.PANEL_SESSION_SECRET ?? '';
  if (sessionSecret.length < MIN_SECRET_LENGTH) {
    throw new ConfigError(`PANEL_SESSION_SECRET must have at least ${MIN_SECRET_LENGTH} characters`);
  }
  return {
    auth: readProvider(env) === 'supabase' ? loadSupabase(env) : loadKeycloak(env),
    baseUrl: requireUrl(env, 'PANEL_BASE_URL'),
    coreApiUrl: requireUrl(env, 'PANEL_CORE_API_URL'),
    sessionSecret,
    analyticsApiUrl: env.PANEL_ANALYTICS_API_URL ? requireUrl(env, 'PANEL_ANALYTICS_API_URL') : null,
  };
}

/**
 * Narrows the settings to Keycloak.
 *
 * @throws {ConfigError} If this deployment signs in with Supabase.
 */
export function keycloakOf(config: PanelConfig): KeycloakAuthConfig {
  if (config.auth.provider !== 'keycloak') {
    throw new ConfigError('This deployment does not sign in with Keycloak');
  }
  return config.auth;
}

/**
 * Narrows the settings to Supabase.
 *
 * @throws {ConfigError} If this deployment signs in with Keycloak.
 */
export function supabaseOf(config: PanelConfig): SupabaseAuthConfig {
  if (config.auth.provider !== 'supabase') {
    throw new ConfigError('This deployment does not sign in with Supabase');
  }
  return config.auth;
}
