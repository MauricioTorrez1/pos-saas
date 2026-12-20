import { describe, expect, it } from 'vitest';

import { formatEnrollmentKey, normalizeCoreUrl, parseConnectCloudRequest, parseEnrollmentInput } from './cloud-link';

describe('reading what the scanner or the owner typed', () => {
  it('takes the address and the key from a scanned QR', () => {
    expect(parseEnrollmentInput('https://pos-core-123.us-east1.run.app#K7M4-Q2XP')).toEqual({ key: 'K7M4Q2XP', coreUrl: 'https://pos-core-123.us-east1.run.app' });
  });

  it.each(['K7M4-Q2XP', 'k7m4q2xp', ' K7M4 Q2XP ', 'k7m4-q2xp\n'])('takes a typed key (%j) and no address', (typed) => {
    expect(parseEnrollmentInput(typed)).toEqual({ key: 'K7M4Q2XP', coreUrl: null });
  });

  it('still finds the key when a keyboard of another layout garbled the address', () => {
    expect(parseEnrollmentInput("https¿--pos-core-123.us-east1.run.app'K7M4-Q2XP")).toEqual({ key: 'K7M4Q2XP', coreUrl: null });
    expect(parseEnrollmentInput('https¿--pos-core#K7M4-Q2XP')).toEqual({ key: 'K7M4Q2XP', coreUrl: null });
  });

  it.each(['', 'K7M4-Q2X', 'K7M4-Q2XI', 'K7M4-Q2XPP', 'ABCDK7M4Q2XP', '7501234567890'])('finds no key in %j', (typed) => {
    expect(parseEnrollmentInput(typed).key).toBeNull();
  });

  it('formats a key as the command prints it', () => {
    expect(formatEnrollmentKey('K7M4Q2XP')).toBe('K7M4-Q2XP');
  });
});

describe('the address of the core', () => {
  it.each([
    ['https://pos-core-123.us-east1.run.app/', 'https://pos-core-123.us-east1.run.app'],
    [' https://core.example.com ', 'https://core.example.com'],
    ['http://127.0.0.1:8080', 'http://127.0.0.1:8080'],
  ])('accepts %j', (typed, expected) => {
    expect(normalizeCoreUrl(typed)).toBe(expected);
  });

  it.each(['http://core.example.com', 'ftp://core.example.com', 'https://user:pw@core.example.com', 'https://core.example.com?x=1', 'core.example.com', ''])(
    'refuses %j',
    (typed) => {
      expect(normalizeCoreUrl(typed)).toBeNull();
    },
  );
});

describe('the request that crosses the bridge', () => {
  it('passes two texts of a sensible length', () => {
    expect(parseConnectCloudRequest({ input: 'K7M4-Q2XP', coreUrl: '' })).toEqual({ input: 'K7M4-Q2XP', coreUrl: '' });
  });

  it.each([null, 'K7M4', { input: 1, coreUrl: '' }, { input: 'x'.repeat(301), coreUrl: '' }, { input: '' }])('refuses %j', (value) => {
    expect(() => parseConnectCloudRequest(value)).toThrow(TypeError);
  });
});
