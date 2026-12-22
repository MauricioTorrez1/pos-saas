import { describe, expect, it } from 'vitest';
import { ConfigError, keycloakOf, loadConfig, supabaseOf } from './config';

const valid = {
  PANEL_OIDC_ISSUER_URL: 'http://localhost:8180/realms/pos',
  PANEL_BASE_URL: 'http://localhost:3000',
  PANEL_CORE_API_URL: 'http://localhost:8080',
  PANEL_SESSION_SECRET: 'x'.repeat(32),
} as unknown as NodeJS.ProcessEnv;

describe('loadConfig', () => {
  it('reads the settings and defaults the client id to pos-panel', () => {
    const config = loadConfig(valid);

    expect(config.auth).toEqual({
      provider: 'keycloak',
      clientId: 'pos-panel',
      issuerUrl: new URL('http://localhost:8180/realms/pos'),
    });
    expect(config.baseUrl.origin).toBe('http://localhost:3000');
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

  describe('PANEL_AUTH_PROVIDER, which mirrors core.auth.provider', () => {
    const supabase = {
      ...valid,
      PANEL_OIDC_ISSUER_URL: undefined,
      PANEL_AUTH_PROVIDER: 'supabase',
      PANEL_SUPABASE_URL: 'https://abcd.supabase.co',
      PANEL_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_test',
    } as unknown as NodeJS.ProcessEnv;

    it('reads Supabase without the Keycloak variables, with no secret key and one proxy by default', () => {
      const auth = supabaseOf(loadConfig(supabase));

      expect(auth.url.href).toBe('https://abcd.supabase.co/');
      expect(auth.secretKey).toBeNull();
      expect(auth.turnstileSiteKey).toBeNull();
      expect(auth.trustedProxyHops).toBe(1);
      expect(auth.pwnedPasswordsUrl.href).toBe('https://api.pwnedpasswords.com/');
      expect(() => keycloakOf(loadConfig(supabase))).toThrow(ConfigError);
    });

    it('rejects an unknown provider instead of falling back to one', () => {
      expect(() => loadConfig({ ...valid, PANEL_AUTH_PROVIDER: 'keycloack' } as unknown as NodeJS.ProcessEnv)).toThrow(
        /keycloak or supabase/,
      );
    });

    it('requires the publishable key', () => {
      const env = { ...supabase, PANEL_SUPABASE_PUBLISHABLE_KEY: '' } as unknown as NodeJS.ProcessEnv;
      expect(() => loadConfig(env)).toThrow('PANEL_SUPABASE_PUBLISHABLE_KEY is not set');
    });

    it('refuses plain http to a remote Supabase', () => {
      const env = { ...supabase, PANEL_SUPABASE_URL: 'http://abcd.supabase.co' } as unknown as NodeJS.ProcessEnv;
      expect(() => loadConfig(env)).toThrow(/https/);
    });

    it('accepts only a new secret key, and never echoes it', () => {
      const legacy = { ...supabase, PANEL_SUPABASE_SECRET_KEY: 'eyJhbGciOi.legacy' } as unknown as NodeJS.ProcessEnv;
      expect(() => loadConfig(legacy)).toThrow(/sb_secret_/);
      expect(() => loadConfig(legacy)).not.toThrow(/legacy/);
      const modern = { ...supabase, PANEL_SUPABASE_SECRET_KEY: 'sb_secret_x' } as unknown as NodeJS.ProcessEnv;
      expect(supabaseOf(loadConfig(modern)).secretKey).toBe('sb_secret_x');
    });

    it('validates the number of trusted proxies', () => {
      const env = { ...supabase, PANEL_TRUSTED_PROXY_HOPS: '-1' } as unknown as NodeJS.ProcessEnv;
      expect(() => loadConfig(env)).toThrow(/PANEL_TRUSTED_PROXY_HOPS/);
    });
  });
});
