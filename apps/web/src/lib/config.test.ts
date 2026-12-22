import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from './config';

const valid = {
  PANEL_SUPABASE_URL: 'https://abcd.supabase.co',
  PANEL_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test',
  PANEL_BASE_URL: 'http://localhost:3000',
  PANEL_CORE_API_URL: 'http://localhost:8080',
  PANEL_SESSION_SECRET: 'x'.repeat(32),
} as unknown as NodeJS.ProcessEnv;

describe('loadConfig', () => {
  it('reads Supabase with no secret key, no CAPTCHA and one proxy by default', () => {
    const config = loadConfig(valid);

    expect(config.auth.url.href).toBe('https://abcd.supabase.co/');
    expect(config.auth.publishableKey).toBe('sb_publishable_test');
    expect(config.auth.secretKey).toBeNull();
    expect(config.auth.turnstileSiteKey).toBeNull();
    expect(config.auth.trustedProxyHops).toBe(1);
    expect(config.auth.pwnedPasswordsUrl.href).toBe('https://api.pwnedpasswords.com/');
    expect(config.baseUrl.origin).toBe('http://localhost:3000');
  });

  it('accepts the plain http gateway of Compose on this machine', () => {
    const env = { ...valid, PANEL_SUPABASE_URL: 'http://localhost:54321' } as unknown as NodeJS.ProcessEnv;

    expect(loadConfig(env).auth.url.origin).toBe('http://localhost:54321');
  });

  it('rejects a missing URL by name, without printing values', () => {
    const env = { ...valid, PANEL_CORE_API_URL: undefined } as unknown as NodeJS.ProcessEnv;

    expect(() => loadConfig(env)).toThrow('PANEL_CORE_API_URL is not set');
  });

  it('rejects a malformed URL', () => {
    const env = { ...valid, PANEL_BASE_URL: 'localhost' } as unknown as NodeJS.ProcessEnv;

    expect(() => loadConfig(env)).toThrow(ConfigError);
  });

  it('rejects a short session secret and does not echo it', () => {
    const env = { ...valid, PANEL_SESSION_SECRET: 'short-secret' } as unknown as NodeJS.ProcessEnv;

    expect(() => loadConfig(env)).toThrow(/at least 32/);
    expect(() => loadConfig(env)).not.toThrow(/short-secret/);
  });

  it('requires Supabase: the Keycloak variables alone no longer sign anyone in (AUTH-08)', () => {
    const keycloakOnly = {
      ...valid,
      PANEL_SUPABASE_URL: undefined,
      PANEL_OIDC_ISSUER_URL: 'http://localhost:8180/realms/pos',
    } as unknown as NodeJS.ProcessEnv;

    expect(() => loadConfig(keycloakOnly)).toThrow('PANEL_SUPABASE_URL is not set');
  });

  it('requires the publishable key', () => {
    const env = { ...valid, PANEL_SUPABASE_PUBLISHABLE_KEY: '' } as unknown as NodeJS.ProcessEnv;
    expect(() => loadConfig(env)).toThrow('PANEL_SUPABASE_PUBLISHABLE_KEY is not set');
  });

  it('refuses plain http to a remote Supabase', () => {
    const env = { ...valid, PANEL_SUPABASE_URL: 'http://abcd.supabase.co' } as unknown as NodeJS.ProcessEnv;
    expect(() => loadConfig(env)).toThrow(/https/);
  });

  it('accepts only a new secret key, and never echoes it', () => {
    const legacy = { ...valid, PANEL_SUPABASE_SECRET_KEY: 'eyJhbGciOi.legacy' } as unknown as NodeJS.ProcessEnv;
    expect(() => loadConfig(legacy)).toThrow(/sb_secret_/);
    expect(() => loadConfig(legacy)).not.toThrow(/legacy/);
    const modern = { ...valid, PANEL_SUPABASE_SECRET_KEY: 'sb_secret_x' } as unknown as NodeJS.ProcessEnv;
    expect(loadConfig(modern).auth.secretKey).toBe('sb_secret_x');
  });

  it('validates the number of trusted proxies', () => {
    const env = { ...valid, PANEL_TRUSTED_PROXY_HOPS: '-1' } as unknown as NodeJS.ProcessEnv;
    expect(() => loadConfig(env)).toThrow(/PANEL_TRUSTED_PROXY_HOPS/);
  });
});
