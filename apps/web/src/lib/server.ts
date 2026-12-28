import { cookies, headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { cache } from 'react';
import { createCoreApi, type CoreApi } from './catalog/core-api';
import { loadConfig, type PanelConfig } from './config';
import { createBranchesApi, type BranchesApi } from './branches/branches-api';
import { createOnboardingApi, type OnboardingApi } from './onboarding/onboarding-api';
import { createIntegrationsApi, type IntegrationsApi } from './integrations/integrations-api';
import { fetchMe, type MeResult } from './core-client';
import { createInvoicingApi, type InvoicingApi } from './invoicing/invoicing-api';
import { createAccountingApi, type AccountingApi } from './accounting/accounting-api';
import { createAlertsApi, type AlertsApi } from './alerts/alerts-api';
import { createPromotionsApi, type PromotionsApi } from './promotions/promotions-api';
import { createCouponsApi, type CouponsApi } from './promotions/coupons-api';
import { createCustomersApi, type CustomersApi } from './customers/customers-api';
import { createRepairsApi, type RepairsApi } from './repairs/repairs-api';
import { readSession } from './session-cookies';
import { sessionEnd, type Session } from './session';
import { clientIpFrom, type CallContext } from './supabase-auth';
import { createUsersApi, type UsersApi } from './users/users-api';
import { createRolesApi, type RolesApi } from './roles/roles-api';
import { createWebOrdersApi, type WebOrdersApi } from './storefront/orders';
import { createStorefrontApi, type StorefrontApi } from './storefront/storefront-api';
import { createBusinessApi, type BusinessApi } from './business/business-api';

let cachedConfig: PanelConfig | undefined;

/** Settings of the panel, validated once per process. Server-side code only. */
export function getConfig(): PanelConfig {
  cachedConfig ??= loadConfig();
  return cachedConfig;
}

/**
 * Reads the session of the current request in a Server Component, Server Action or Route Handler.
 *
 * @returns The session, or `null` if the user is not signed in.
 */
export async function getSession(): Promise<Session | null> {
  const config = getConfig();
  const session = await readSession(await cookies(), config.sessionSecret);
  // A session past its limits, or still owing its second factor, does not count as signed in. The proxy revokes it
  // on the next guarded request; pages outside the proxy simply do not trust it.
  if (!session || session.mfa || sessionEnd(session, Math.floor(Date.now() / 1000))) {
    return null;
  }
  return session;
}

/**
 * Reads the session of this request even when it still owes its second factor. Only the second-factor and
 * new-password pages use it.
 *
 * @returns The session within its limits, or `null`.
 */
export async function getPendingSession(): Promise<Session | null> {
  const config = getConfig();
  const session = await readSession(await cookies(), config.sessionSecret);
  return session && !sessionEnd(session, Math.floor(Date.now() / 1000)) ? session : null;
}

/**
 * Details of the visitor that travel with a call to Supabase Auth: the IP from the trusted proxies.
 *
 * @param captchaToken - Turnstile token of the form, if any.
 */
export async function callContext(captchaToken?: string | null): Promise<CallContext> {
  const config = getConfig();
  const clientIp = clientIpFrom((await headers()).get('x-forwarded-for'), config.auth.trustedProxyHops);
  return { clientIp, captchaToken: captchaToken ?? null };
}

/**
 * Reads the session or sends the visitor to the home page. For pages and actions behind the proxy, where a missing
 * session means it ended between two requests.
 */
export async function requireSession(): Promise<Session> {
  const session = await getSession();
  if (!session) {
    redirect('/?error=login_required');
  }
  return session;
}

/**
 * Asks the core who the user is, once per request: the layout and the page of the same request share the answer.
 *
 * @returns The answer of `GET /me`.
 */
export const getMe = cache(async (): Promise<MeResult> => {
  const session = await requireSession();
  return fetchMe(getConfig(), session.accessToken);
});

/**
 * A client of the catalog endpoints with the token of this request.
 *
 * @returns The client; it lives only on the server.
 */
export async function getCoreApi(): Promise<CoreApi> {
  const session = await requireSession();
  return createCoreApi(getConfig(), session.accessToken);
}

/**
 * A client of the invoicing endpoints with the token of this request.
 *
 * @returns The client; it lives only on the server.
 */
export async function getInvoicingApi(): Promise<InvoicingApi> {
  const session = await requireSession();
  return createInvoicingApi(getConfig(), session.accessToken);
}

/**
 * A client of the customer endpoints with the token of this request.
 *
 * @returns The client; it lives only on the server.
 */
export async function getCustomersApi(): Promise<CustomersApi> {
  const session = await requireSession();
  return createCustomersApi(getConfig(), session.accessToken);
}

/**
 * A client of the repair endpoints with the token of this request (ADR 0167).
 *
 * @returns The client; it lives only on the server.
 */
export async function getRepairsApi(): Promise<RepairsApi> {
  const session = await requireSession();
  return createRepairsApi(getConfig(), session.accessToken);
}

/**
 * Creates the client of the user endpoints for the current session (AUTH-05).
 *
 * @returns A client bound to the session's access token; redirects home without a session.
 */
export async function getUsersApi(): Promise<UsersApi> {
  const session = await requireSession();
  return createUsersApi(getConfig(), session.accessToken);
}

/**
 * Builds a client of the role endpoints (F4-07) for the current session; redirects to sign-in without one.
 *
 * @returns The client, bound to the access token of the session.
 */
export async function getRolesApi(): Promise<RolesApi> {
  const session = await requireSession();
  return createRolesApi(getConfig(), session.accessToken);
}

/**
 * Creates the client of the promotion endpoints for the current session (F3-16).
 *
 * @returns A client bound to the session's access token; redirects home without a session.
 */
export async function getPromotionsApi(): Promise<PromotionsApi> {
  const session = await requireSession();
  return createPromotionsApi(getConfig(), session.accessToken);
}

/**
 * Creates the client of the coupon endpoints for the current session (F3-15).
 *
 * @returns A client bound to the session's access token; redirects home without a session.
 */
export async function getCouponsApi(): Promise<CouponsApi> {
  const session = await requireSession();
  return createCouponsApi(getConfig(), session.accessToken);
}

/**
 * Creates the client of the fraud alert endpoints for the current session (F4-09).
 *
 * @returns A client bound to the session's access token; redirects home without a session.
 */
export async function getAlertsApi(): Promise<AlertsApi> {
  const session = await requireSession();
  return createAlertsApi(getConfig(), session.accessToken);
}

/**
 * Creates the client of the branch and transfer endpoints for the current session (F4-05, F4-06).
 *
 * @returns A client bound to the session's access token; redirects home without a session.
 */
export async function getBranchesApi(): Promise<BranchesApi> {
  const session = await requireSession();
  return createBranchesApi(getConfig(), session.accessToken);
}

/**
 * Creates the client of the setup wizard and plan endpoints for the current session (F4-02, F4-03).
 *
 * @returns A client bound to the session's access token; redirects home without a session.
 */
export async function getOnboardingApi(): Promise<OnboardingApi> {
  const session = await requireSession();
  return createOnboardingApi(getConfig(), session.accessToken);
}

/**
 * Creates the client of the modules, the tables and the controlled sales for the current session (F4-19, F4-21).
 *
 * @returns A client bound to the session's access token; redirects home without a session.
 */
export async function getBusinessApi(): Promise<BusinessApi> {
  const session = await requireSession();
  return createBusinessApi(getConfig(), session.accessToken);
}

/**
 * Creates the client of the API keys and webhooks for the current session (F4-10, F4-11).
 *
 * @returns A client bound to the session's access token; redirects home without a session.
 */
export async function getIntegrationsApi(): Promise<IntegrationsApi> {
  const session = await requireSession();
  return createIntegrationsApi(getConfig(), session.accessToken);
}

/**
 * Creates the client of the accounting endpoints for the current session (F5-12, F5-13, F5-14).
 *
 * @returns A client bound to the session's access token; redirects home without a session.
 */
export async function getAccountingApi(): Promise<AccountingApi> {
  const session = await requireSession();
  return createAccountingApi(getConfig(), session.accessToken);
}

/**
 * Creates the client of the owner's storefront endpoints for the current session (F3-01, ADR 0155).
 *
 * @returns A client bound to the session's access token; redirects home without a session.
 */
export async function getStorefrontApi(): Promise<StorefrontApi> {
  const session = await requireSession();
  return createStorefrontApi(getConfig(), session.accessToken);
}

/**
 * Creates the client of the owner's web order endpoints for the current session (F3-03, F3-04, ADR 0162).
 *
 * @returns A client bound to the session's access token; redirects home without a session.
 */
export async function getWebOrdersApi(): Promise<WebOrdersApi> {
  const session = await requireSession();
  return createWebOrdersApi(getConfig(), session.accessToken);
}
