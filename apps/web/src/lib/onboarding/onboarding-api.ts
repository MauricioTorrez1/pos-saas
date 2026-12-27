import { createCoreCaller, type CoreResult } from '../catalog/core-api';
import type { PanelConfig } from '../config';
import type { BusinessType } from '../signup/signup';

/** The modules a plan can turn on (ADR 0156), as the core names them. */
export type ModuleKey =
  | 'recipes'
  | 'traceability'
  | 'purchasing'
  | 'invoicing'
  | 'promotions'
  | 'repairs'
  | 'accounting'
  | 'dining'
  | 'pharmacy';

/** What a plan counts. */
export type LimitedResource = 'branches' | 'registers' | 'users' | 'products';

/** What the wizard chose for the business (`GET /setup`). */
export interface BusinessSetup {
  businessType: BusinessType;
  modules: ModuleKey[];
  /** The chosen modules that the plan also turns on. */
  effectiveModules: ModuleKey[];
  units: string[];
  categories: string[];
  taxRateBp: number;
  pricesIncludeTax: boolean;
  ticketHeader: string;
  shortcuts: Record<string, string>;
  revision: number;
  appliedAt: string;
}

/** What `PUT /setup` takes: the modules and header are optional and default to those of the type. */
export interface SetupRequest {
  businessType: BusinessType;
  modules?: ModuleKey[];
  ticketHeader?: string;
}

/** How much of a resource the business uses; `limit` is null when the plan has none. */
export interface ResourceUsage {
  used: number;
  limit: number | null;
  exceeded: boolean;
}

/** A plan to compare. */
export interface PlanCatalogEntry {
  code: string;
  name: string;
  limits: Record<LimitedResource, number | null>;
  modules: ModuleKey[];
}

/** `GET /plan`. */
export interface PlanPage {
  plan: string;
  name: string;
  usage: Record<LimitedResource, ResourceUsage>;
  modules: ModuleKey[];
  catalog: PlanCatalogEntry[];
}

/** A client of the setup and plan endpoints bound to one request's token. Server-side only. */
export interface OnboardingApi {
  setup(): Promise<CoreResult<BusinessSetup>>;
  applySetup(request: SetupRequest): Promise<CoreResult<BusinessSetup>>;
  plan(): Promise<CoreResult<PlanPage>>;
}

/**
 * Creates a client of `/setup` and `/plan` (F4-02, F4-03). Only the owner may call them (`business.setup`); the core
 * answers 403 to anyone else whatever the panel shows.
 *
 * @param config - Panel settings; only `coreApiUrl` is used.
 * @param accessToken - Access token of the session.
 * @param fetcher - HTTP client; tests pass a fake.
 */
export function createOnboardingApi(config: PanelConfig, accessToken: string, fetcher: typeof fetch = fetch): OnboardingApi {
  const call = createCoreCaller(config, accessToken, fetcher);
  return {
    setup() {
      return call<BusinessSetup>('/setup');
    },
    applySetup(request) {
      return call<BusinessSetup>('/setup', { method: 'PUT', body: JSON.stringify(request) });
    },
    plan() {
      return call<PlanPage>('/plan');
    },
  };
}
