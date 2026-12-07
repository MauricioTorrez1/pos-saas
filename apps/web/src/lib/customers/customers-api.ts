import { createCoreCaller, type CoreResult } from '../catalog/core-api';
import type { PanelConfig } from '../config';
import type { Customer, CustomerHistoryPage, CustomerPage, CustomerRequest } from './types';

/** Customers per page of the list and entries per page of the history. The core accepts up to 100. */
export const CUSTOMER_PAGE_SIZE = 50;

/** A client of the customer endpoints bound to one request's token. Server-side only. */
export interface CustomersApi {
  search(query: string, includeInactive: boolean, page: number): Promise<CoreResult<CustomerPage>>;
  get(id: string): Promise<CoreResult<Customer>>;
  create(idempotencyKey: string, request: CustomerRequest): Promise<CoreResult<Customer>>;
  update(id: string, request: CustomerRequest): Promise<CoreResult<Customer>>;
  erase(id: string, expectedRevision: number): Promise<CoreResult<Customer>>;
  history(id: string, page: number): Promise<CoreResult<CustomerHistoryPage>>;
}

/**
 * Creates a client of the customer endpoints (F2-04, F2-05, ADR 0091).
 *
 * @param config - Panel settings; only `coreApiUrl` is used.
 * @param accessToken - Access token of the session.
 * @param fetcher - HTTP client; tests pass a fake.
 */
export function createCustomersApi(config: PanelConfig, accessToken: string, fetcher: typeof fetch = fetch): CustomersApi {
  const call = createCoreCaller(config, accessToken, fetcher);
  const path = (id: string) => `/customers/${encodeURIComponent(id)}`;
  return {
    search(query, includeInactive, page) {
      const params = new URLSearchParams({ page: String(page), size: String(CUSTOMER_PAGE_SIZE) });
      if (query.trim() !== '') {
        params.set('q', query.trim());
      }
      if (includeInactive) {
        params.set('inactive', 'true');
      }
      return call<CustomerPage>(`/customers?${params.toString()}`);
    },
    get(id) {
      return call<Customer>(path(id));
    },
    create(idempotencyKey, request) {
      return call<Customer>('/customers', {
        method: 'POST',
        headers: { 'Idempotency-Key': idempotencyKey },
        body: JSON.stringify(request),
      });
    },
    update(id, request) {
      return call<Customer>(path(id), { method: 'PATCH', body: JSON.stringify(request) });
    },
    erase(id, expectedRevision) {
      return call<Customer>(`${path(id)}/erase`, { method: 'POST', body: JSON.stringify({ expectedRevision }) });
    },
    history(id, page) {
      return call<CustomerHistoryPage>(`${path(id)}/history?page=${String(page)}&size=${String(CUSTOMER_PAGE_SIZE)}`);
    },
  };
}
