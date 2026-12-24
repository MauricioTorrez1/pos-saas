import type { PanelConfig } from '../config';

/**
 * Metadata server of Cloud Run: it signs ID tokens for the service account the panel runs as (ADR 0133).
 * Reachable only from inside Google Cloud, so the panel asks for a token only when the setting says it runs there.
 */
export const METADATA_IDENTITY_URL =
  'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/identity';

const METADATA_TIMEOUT_MS = 3_000;
/** Google signs ID tokens for one hour; renewing after 50 minutes leaves room for clock skew and slow calls. */
const TOKEN_REUSE_MS = 50 * 60 * 1_000;

/** Thrown when the metadata server does not give a token; callers report the analytics service as unavailable. */
export class ServiceIdentityError extends Error {}

interface CachedToken {
  audience: string;
  token: string;
  expiresAt: number;
}

let cached: CachedToken | null = null;

/**
 * Builds the headers that let the panel through the IAM check of the private analytics service on Cloud Run.
 *
 * The token goes in `X-Serverless-Authorization`, which Cloud Run checks and removes, so `Authorization` still
 * carries the owner's own token for the service's `GET /me` question to the core (ADR 0133). Outside Cloud Run
 * (local Compose, e2e) the setting is off and no header is added.
 *
 * @param config - Panel settings; the audience is the origin of `analyticsApiUrl`.
 * @param fetcher - HTTP client; tests pass a fake.
 * @param now - Clock in milliseconds; tests pass their own.
 * @returns The extra headers, empty when the setting is off.
 * @throws {ServiceIdentityError} When the metadata server does not answer with a token.
 */
export async function analyticsServiceHeaders(
  config: Pick<PanelConfig, 'analyticsApiUrl' | 'analyticsCloudRunAuth'>,
  fetcher: typeof fetch = fetch,
  now: () => number = Date.now,
): Promise<Record<string, string>> {
  if (!config.analyticsCloudRunAuth || !config.analyticsApiUrl) {
    return {};
  }
  const audience = config.analyticsApiUrl.origin;
  if (cached === null || cached.audience !== audience || cached.expiresAt <= now()) {
    cached = { audience, token: await fetchIdToken(audience, fetcher), expiresAt: now() + TOKEN_REUSE_MS };
  }
  return { 'X-Serverless-Authorization': `Bearer ${cached.token}` };
}

/** Forgets the cached token. Tests call it between cases. */
export function resetServiceIdentityCache(): void {
  cached = null;
}

async function fetchIdToken(audience: string, fetcher: typeof fetch): Promise<string> {
  const url = new URL(METADATA_IDENTITY_URL);
  url.searchParams.set('audience', audience);
  let response: Response;
  try {
    response = await fetcher(url, {
      headers: { 'Metadata-Flavor': 'Google' },
      cache: 'no-store',
      signal: AbortSignal.timeout(METADATA_TIMEOUT_MS),
    });
  } catch {
    throw new ServiceIdentityError('the metadata server did not answer');
  }
  const token = response.ok ? (await response.text()).trim() : '';
  if (!token) {
    throw new ServiceIdentityError(`the metadata server answered ${response.status} without a token`);
  }
  return token;
}
