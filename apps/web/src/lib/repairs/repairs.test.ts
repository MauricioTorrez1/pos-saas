import { describe, expect, it, vi } from 'vitest';
import type { PanelConfig } from '../config';
import { createRepairsApi } from './repairs-api';
import { isExpired, MIN_REFRESH_DELAY_MS, photoLoadOf, REFRESH_MARGIN_MS, refreshDelay } from './repairs';
import type { RepairPhoto } from './types';

const CONFIG = { coreApiUrl: 'http://core.test' } as unknown as PanelConfig;
const NOW = Date.parse('2026-12-28T18:00:00Z');

function photo(expiresInMs: number): RepairPhoto {
  return {
    id: crypto.randomUUID(),
    contentType: 'image/jpeg',
    sizeBytes: 1000,
    takenAt: '2026-12-28T17:00:00Z',
    url: 'https://storage.test/sign/a.jpg?token=x',
    urlExpiresAt: new Date(NOW + expiresInMs).toISOString(),
  };
}

function failure(status: number) {
  return { ok: false as const, status, detail: null, problem: null };
}

describe('photoLoadOf', () => {
  it('keeps the photos and says when they were erased', () => {
    const load = photoLoadOf({ ok: true, data: { photos: [photo(300_000)], erasedAt: null } });
    expect(load.kind).toBe('ok');
    expect(photoLoadOf({ ok: true, data: { photos: [], erasedAt: '2026-12-28T17:00:00Z' } })).toEqual({
      kind: 'ok',
      listing: { photos: [], erasedAt: '2026-12-28T17:00:00Z' },
    });
  });

  it('hides the gallery for a role without the permission and explains every other failure in plain words', () => {
    expect(photoLoadOf(failure(403))).toEqual({ kind: 'forbidden' });
    expect(photoLoadOf(failure(503))).toEqual({ kind: 'error', message: expect.stringContaining('almacén de fotos') });
    expect(photoLoadOf(failure(0))).toEqual({ kind: 'error', message: expect.stringContaining('conexión') });
    expect(photoLoadOf(failure(500))).toEqual({ kind: 'error', message: 'No pudimos cargar las fotos. Intenta de nuevo.' });
  });
});

describe('refreshDelay', () => {
  it('asks again shortly before the first address expires', () => {
    expect(refreshDelay([photo(300_000), photo(120_000)], NOW)).toBe(120_000 - REFRESH_MARGIN_MS);
  });

  it('never asks in a loop, and has nothing to refresh without photos', () => {
    expect(refreshDelay([photo(-60_000)], NOW)).toBe(MIN_REFRESH_DELAY_MS);
    expect(refreshDelay([], NOW)).toBeNull();
    expect(refreshDelay([{ ...photo(0), urlExpiresAt: 'nonsense' }], NOW)).toBe(MIN_REFRESH_DELAY_MS);
  });
});

describe('isExpired', () => {
  it('treats an address inside the margin as expired', () => {
    expect(isExpired(photo(300_000), NOW)).toBe(false);
    expect(isExpired(photo(REFRESH_MARGIN_MS - 1), NOW)).toBe(true);
    expect(isExpired({ ...photo(0), urlExpiresAt: '' }, NOW)).toBe(true);
  });
});

describe('createRepairsApi', () => {
  it('calls the repair endpoints with the token and never caches them', async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ photos: [], erasedAt: null }), { status: 200 }));
    const api = createRepairsApi(CONFIG, 'token-1', fetcher as unknown as typeof fetch);

    await api.search(' 00012 ', 1);
    await api.get('0193a5c0-0000-7000-8000-000000000001');
    await api.photos('0193a5c0-0000-7000-8000-000000000001');

    const urls = fetcher.mock.calls.map((call) => String((call as unknown[])[0]));
    expect(urls[0]).toBe('http://core.test/repairs?page=1&size=50&q=00012');
    expect(urls[1]).toBe('http://core.test/repairs/0193a5c0-0000-7000-8000-000000000001');
    expect(urls[2]).toBe('http://core.test/repairs/0193a5c0-0000-7000-8000-000000000001/photos');
    const init = (fetcher.mock.calls[2] as unknown[])[1] as RequestInit;
    expect(new Headers(init.headers).get('Authorization')).toBe('Bearer token-1');
    expect(init.cache).toBe('no-store');
  });
});
