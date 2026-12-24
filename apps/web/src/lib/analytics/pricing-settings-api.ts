/** Client of the core's `/pricing/settings` (ADR 0136). Server-side only; only the owner may call it. */
import type { PanelConfig } from '../config';
import { createCoreCaller, type CoreResult } from '../catalog/core-api';
import { DEFAULT_MIN_MARGIN_BP } from './margin';

/** The pricing settings as the core sends and receives them. */
export interface PricingSettingsView {
  minMarginBasisPoints: number;
}

/** A client of `/pricing/settings` with the token of one request. Server-side only; only the owner may call it. */
export interface PricingSettingsApi {
  read(): Promise<CoreResult<PricingSettingsView>>;
  change(minMarginBasisPoints: number): Promise<CoreResult<PricingSettingsView>>;
}

/**
 * Creates the client of the pricing settings.
 *
 * @param config - Panel settings.
 * @param accessToken - Access token of the owner's session.
 * @param fetcher - HTTP client; tests pass a fake.
 */
export function createPricingSettingsApi(
  config: PanelConfig,
  accessToken: string,
  fetcher: typeof fetch = fetch,
): PricingSettingsApi {
  const call = createCoreCaller(config, accessToken, fetcher);
  return {
    read: () => call<PricingSettingsView>('/pricing/settings'),
    change: (minMarginBasisPoints) =>
      call<PricingSettingsView>('/pricing/settings', {
        method: 'PUT',
        body: JSON.stringify({ minMarginBasisPoints }),
      }),
  };
}

/**
 * Reads the stored minimum margin, falling back to the default when the core does not answer, so the combos still
 * load with the same 15 % the analytics service would use.
 *
 * @param api - Client of the pricing settings.
 * @returns The basis points and whether they came from the core.
 */
export async function readMinMargin(api: PricingSettingsApi): Promise<{ basisPoints: number; stored: boolean }> {
  const result = await api.read();
  return result.ok
    ? { basisPoints: result.data.minMarginBasisPoints, stored: true }
    : { basisPoints: DEFAULT_MIN_MARGIN_BP, stored: false };
}
