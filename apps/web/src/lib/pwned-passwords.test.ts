import { describe, expect, it, vi } from 'vitest';
import { checkPwnedPassword, rangeContains } from './pwned-passwords';

// SHA-1 of "password" is 5BAA61E4C9B93F3F0682250B6CF8331B7EE68FD8.
const PREFIX = '5BAA6';
const SUFFIX = '1E4C9B93F3F0682250B6CF8331B7EE68FD8';
const BASE = new URL('https://pwned.test');

function answering(body: string, status = 200) {
  return vi.fn<typeof fetch>(async () => new Response(body, { status }));
}

describe('checkPwnedPassword', () => {
  it('sends only the first five characters of the hash, with padding', async () => {
    const fetcher = answering('');

    await checkPwnedPassword('password', BASE, fetcher);

    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`https://pwned.test/range/${PREFIX}`);
    expect(String(url)).not.toContain(SUFFIX);
    expect((init?.headers as Record<string, string>)['Add-Padding']).toBe('true');
  });

  it('finds a leaked password in the range', async () => {
    const verdict = await checkPwnedPassword('password', BASE, answering(`0018A45C4D1DEF81644B54AB7F969B88D65:1\r\n${SUFFIX}:9545824`));

    expect(verdict).toBe('leaked');
  });

  it('calls a password clean when its suffix is missing or only padding', async () => {
    expect(await checkPwnedPassword('password', BASE, answering('0018A45C4D1DEF81644B54AB7F969B88D65:3'))).toBe('clean');
    expect(await checkPwnedPassword('password', BASE, answering(`${SUFFIX}:0`))).toBe('clean');
  });

  it('fails open when the service errors or does not answer', async () => {
    expect(await checkPwnedPassword('password', BASE, answering('', 503))).toBe('unknown');
    const offline = vi.fn<typeof fetch>(async () => {
      throw new TypeError('fetch failed');
    });
    expect(await checkPwnedPassword('password', BASE, offline)).toBe('unknown');
  });
});

describe('rangeContains', () => {
  it('ignores case and surrounding spaces', () => {
    expect(rangeContains(` ${SUFFIX.toLowerCase()}:2 \n`, SUFFIX)).toBe(true);
  });
});
