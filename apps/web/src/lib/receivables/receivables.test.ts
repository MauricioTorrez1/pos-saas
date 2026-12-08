import { describe, expect, it, vi } from 'vitest';
import { canAccess } from '../access';
import type { PanelConfig } from '../config';
import { createCustomersApi } from '../customers/customers-api';
import { dayOrNull, parseLimitCents, totalOf } from './receivables';

const CONFIG = { coreApiUrl: 'http://core.test' } as unknown as PanelConfig;
const CUSTOMER_ID = '0193a5c0-0000-7000-8000-000000002001';

function fakeCore(body: unknown = {}, status = 200) {
  return vi.fn(async () => new Response(JSON.stringify(body), { status }));
}

describe('receivables in the panel (F2-09, F2-10)', () => {
  it('sets the credit limit with PUT and the revision the page saw', async () => {
    const fetcher = fakeCore({ id: CUSTOMER_ID });
    await createCustomersApi(CONFIG, 'token', fetcher as unknown as typeof fetch).setCreditLimit(CUSTOMER_ID, 3, 500_000);

    const [url, init] = fetcher.mock.calls[0] as unknown as [URL, RequestInit];
    expect(url.pathname).toBe(`/customers/${CUSTOMER_ID}/credit-limit`);
    expect(init.method).toBe('PUT');
    expect(JSON.parse(init.body as string)).toEqual({ expectedRevision: 3, creditLimitCents: 500_000 });
  });

  it('reads the statement of a period and the aging', async () => {
    const fetcher = fakeCore({});
    const api = createCustomersApi(CONFIG, 'token', fetcher as unknown as typeof fetch);
    await api.statement(CUSTOMER_ID, '2026-11-01', null);
    await api.statement(CUSTOMER_ID, null, null);
    await api.aging();

    const urls = fetcher.mock.calls.map((call) => (call as unknown as [URL])[0]);
    expect(urls[0]!.pathname).toBe(`/customers/${CUSTOMER_ID}/statement`);
    expect(Object.fromEntries(urls[0]!.searchParams)).toEqual({ from: '2026-11-01' });
    expect(urls[1]!.search).toBe('');
    expect(urls[2]!.pathname).toBe('/receivables/aging');
  });

  it('reads a limit in pesos as whole cents, zero included', () => {
    expect(parseLimitCents('5,000')).toBe(500_000);
    expect(parseLimitCents('$2500.5')).toBe(250_050);
    expect(parseLimitCents('0')).toBe(0);
    expect(parseLimitCents('-1')).toBeNull();
    expect(parseLimitCents('12.345')).toBeNull();
  });

  it('keeps only real days from a link and adds up the buckets', () => {
    expect(dayOrNull('2026-12-01')).toBe('2026-12-01');
    expect(dayOrNull('ayer')).toBeNull();
    expect(dayOrNull(undefined)).toBeNull();
    expect(totalOf({ upTo30Cents: 1, upTo60Cents: 2, upTo90Cents: 3, over90Cents: 4 })).toBe(10);
  });

  it('lets only the owner and the manager see what customers owe', () => {
    expect(canAccess('/receivables', 'owner')).toBe(true);
    expect(canAccess('/receivables', 'manager')).toBe(true);
    expect(canAccess('/receivables', 'cashier')).toBe(false);
    expect(canAccess(`/customers/${CUSTOMER_ID}/statement`, 'cashier')).toBe(false);
  });
});
