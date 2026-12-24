import { describe, expect, it, vi } from 'vitest';
import {
  lookupRepairStatus,
  normalizeRepairFolio,
  phoneDigits,
  repairProblemMessage,
  statusLabel,
} from './repair-status';

describe('normalizeRepairFolio', () => {
  it('accepts the printed folio in any case, with spaces or without its dashes', () => {
    expect(normalizeRepairFolio('TLAP-RC1-00001')).toBe('TLAP-RC1-00001');
    expect(normalizeRepairFolio(' tlap-rc1-00001 ')).toBe('TLAP-RC1-00001');
    expect(normalizeRepairFolio('tlap rc1 00001')).toBe('TLAP-RC1-00001');
    expect(normalizeRepairFolio('TLAPRC100001')).toBe('TLAP-RC1-00001');
  });

  it('refuses what cannot be a repair folio: a card folio, a sale folio or a short number', () => {
    expect(normalizeRepairFolio('TLAPC10000001')).toBeNull();
    expect(normalizeRepairFolio('T1-000123')).toBeNull();
    expect(normalizeRepairFolio('00001')).toBeNull();
    expect(normalizeRepairFolio('TLAP-XC1-00001')).toBeNull();
    expect(normalizeRepairFolio('A'.repeat(41))).toBeNull();
  });
});

describe('phoneDigits', () => {
  it('keeps only the digits of a phone of 10 to 15 of them', () => {
    expect(phoneDigits('55 1234-5678')).toBe('5512345678');
    expect(phoneDigits('+52 (55) 1234 5678')).toBe('525512345678');
    expect(phoneDigits('123456789')).toBeNull();
    expect(phoneDigits('1234567890123456')).toBeNull();
  });
});

describe('lookupRepairStatus', () => {
  it('posts the folio, the phone and the solved challenge to the public endpoint of the core', async () => {
    const fetcher = vi.fn(async () => Response.json({ folio: 'TLAP-RC1-00001', status: 'ready' }));

    const result = await lookupRepairStatus(new URL('http://core'), 'TLAP-RC1-00001', '5512345678', { challenge: 'c', solution: '7' }, fetcher);

    expect(result.ok).toBe(true);
    const [url, init] = fetcher.mock.calls[0] as unknown as [URL, RequestInit];
    expect(url.toString()).toBe('http://core/public/repair-status/lookup');
    expect(JSON.parse(init.body as string)).toEqual({ folio: 'TLAP-RC1-00001', phone: '5512345678', challenge: 'c', solution: '7' });
  });

  it('turns the refusal of the core into its code', async () => {
    const fetcher = vi.fn(async () => Response.json({ code: 'repair_not_found' }, { status: 404 }));

    const result = await lookupRepairStatus(new URL('http://core'), 'TLAP-RC1-00001', '5512345678', { challenge: 'c', solution: '7' }, fetcher);

    expect(result).toEqual({ ok: false, problem: { code: 'repair_not_found', fieldErrors: [], providerMessage: null } });
  });
});

describe('messages', () => {
  it('names the states as the register does and never says which of folio or phone was wrong', () => {
    expect(statusLabel('waiting_part')).toBe('Esperando refacción');
    expect(repairProblemMessage('repair_not_found')).toMatch(/ese folio y ese teléfono/u);
    expect(repairProblemMessage('something_new')).toBe(repairProblemMessage('unavailable'));
  });
});
