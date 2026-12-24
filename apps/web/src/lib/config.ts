/**
 * Settings of Supabase Auth (ADR 0115, ADR 0122), the only identity provider since Keycloak left (AUTH-08). Every
 * call to it leaves from the server of the panel.
 */
export interface SupabaseAuthConfig {
  /**
   * Base of the project, for example `https://<ref>.supabase.co`, or `http://localhost:54321` for the Compose
   * gateway. Auth lives under `/auth/v1`.
   */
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
  auth: SupabaseAuthConfig;
  /** Public address of the panel. It builds the redirect and logout URLs. */
  baseUrl: URL;
  /** Address of the Spring Boot core, called only from the server. */
  coreApiUrl: URL;
  /** Secret that encrypts the session cookie. */
  sessionSecret: string;
  /** Address of the analytics service, which reads catalog photos (E1-53). `null` hides that screen's button. */
  analyticsApiUrl: URL | null;
  /**
   * The analytics service is a private Cloud Run service: every call also carries an ID token of the panel's
   * service account (ADR 0133). Off outside Google Cloud.
   */
  analyticsCloudRunAuth: boolean;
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
    auth: loadSupabase(env),
    baseUrl: requireUrl(env, 'PANEL_BASE_URL'),
    coreApiUrl: requireUrl(env, 'PANEL_CORE_API_URL'),
    sessionSecret,
    analyticsApiUrl: env.PANEL_ANALYTICS_API_URL ? requireUrl(env, 'PANEL_ANALYTICS_API_URL') : null,
    analyticsCloudRunAuth: env.PANEL_ANALYTICS_CLOUD_RUN_AUTH === 'true',
  };
}
