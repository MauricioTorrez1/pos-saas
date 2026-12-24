import { afterEach, describe, expect, it } from 'vitest';
import { createAnalyticsApi } from './analytics-api';
import {
  METADATA_IDENTITY_URL,
  ServiceIdentityError,
  analyticsServiceHeaders,
  resetServiceIdentityCache,
} from './service-identity';
import type { PanelConfig } from '../config';

const cloudConfig = {
  analyticsApiUrl: new URL('https://pos-analytics-123.us-east1.run.app'),
  analyticsCloudRunAuth: true,
  coreApiUrl: new URL('https://pos-core-123.us-east1.run.app'),
} as PanelConfig;

function metadataServer(tokens: string[], seen: Request[] = []): typeof fetch {
  return (async (url: URL, init: RequestInit) => {
    const request = new Request(url, init);
    seen.push(request);
    if (request.url.startsWith(METADATA_IDENTITY_URL)) {
      return new Response(tokens.shift() ?? '', { status: 200 });
    }
    return Response.json({ status: 'ready' });
  }) as unknown as typeof fetch;
}

afterEach(() => resetServiceIdentityCache());

describe('analytics service identity', () => {
  it('adds nothing outside Cloud Run', async () => {
    const headers = await analyticsServiceHeaders({ ...cloudConfig, analyticsCloudRunAuth: false }, (() => {
      throw new Error('no call expected');
    }) as unknown as typeof fetch);

    expect(headers).toEqual({});
  });

  it('asks the metadata server for a token whose audience is the service', async () => {
    const seen: Request[] = [];

    const headers = await analyticsServiceHeaders(cloudConfig, metadataServer(['id-token-1'], seen));

    expect(headers).toEqual({ 'X-Serverless-Authorization': 'Bearer id-token-1' });
    const asked = new URL(seen[0]!.url);
    expect(asked.searchParams.get('audience')).toBe('https://pos-analytics-123.us-east1.run.app');
    expect(seen[0]!.headers.get('metadata-flavor')).toBe('Google');
  });

  it('reuses the token until it is about to expire', async () => {
    let clock = 0;
    const fetcher = metadataServer(['first', 'second']);

    const early = await analyticsServiceHeaders(cloudConfig, fetcher, () => clock);
    clock = 49 * 60 * 1_000;
    const stillEarly = await analyticsServiceHeaders(cloudConfig, fetcher, () => clock);
    clock = 51 * 60 * 1_000;
    const renewed = await analyticsServiceHeaders(cloudConfig, fetcher, () => clock);

    expect(early['X-Serverless-Authorization']).toBe('Bearer first');
    expect(stillEarly['X-Serverless-Authorization']).toBe('Bearer first');
    expect(renewed['X-Serverless-Authorization']).toBe('Bearer second');
  });

  it('fails when the metadata server gives no token', async () => {
    const fetcher = (async () => new Response('', { status: 404 })) as unknown as typeof fetch;

    await expect(analyticsServiceHeaders(cloudConfig, fetcher)).rejects.toBeInstanceOf(ServiceIdentityError);
  });

  it('keeps the owner token in Authorization and the service token apart', async () => {
    const seen: Request[] = [];

    const result = await createAnalyticsApi(cloudConfig, 'owner-token', metadataServer(['id-token'], seen)).modelHealth();

    expect(result.ok).toBe(true);
    const call = seen.find((request) => request.url.endsWith('/model-health'))!;
    expect(call.headers.get('authorization')).toBe('Bearer owner-token');
    expect(call.headers.get('x-serverless-authorization')).toBe('Bearer id-token');
  });

  it('reports the service as unavailable when the panel cannot get its token', async () => {
    const fetcher = (async () => {
      throw new TypeError('fetch failed');
    }) as unknown as typeof fetch;

    const result = await createAnalyticsApi(cloudConfig, 'owner-token', fetcher).modelHealth();

    expect(result).toMatchObject({ ok: false, status: 0, reason: 'unavailable' });
  });
});
