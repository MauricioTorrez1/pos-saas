import { createCoreCaller, type CoreResult } from '../catalog/core-api';
import type { PanelConfig } from '../config';
import type { Aging, Statement } from '../receivables/types';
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
  /** Sets what the customer may owe on credit; only the owner may (F2-09). */
  setCreditLimit(id: string, expectedRevision: number, creditLimitCents: number): Promise<CoreResult<Customer>>;
  /** Reads the statement of a customer for a period; both days are `yyyy-MM-dd` (F2-10). */
  statement(id: string, from: string | null, to: string | null): Promise<CoreResult<Statement>>;
  /** Reads what every customer owes, by age (F2-10). */
  aging(): Promise<CoreResult<Aging>>;
}

/**
 * Creates a client of the customer endpoints (F2-04, F2-05, ADR 0092).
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
    setCreditLimit(id, expectedRevision, creditLimitCents) {
      return call<Customer>(`${path(id)}/credit-limit`, { method: 'PUT', body: JSON.stringify({ expectedRevision, creditLimitCents }) });
    },
    statement(id, from, to) {
      const params = new URLSearchParams();
      if (from !== null) {
        params.set('from', from);
      }
      if (to !== null) {
        params.set('to', to);
      }
      const query = params.toString();
      return call<Statement>(`${path(id)}/statement${query === '' ? '' : `?${query}`}`);
    },
    aging() {
      return call<Aging>('/receivables/aging');
    },
  };
}
