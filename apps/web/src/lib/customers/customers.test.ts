import { describe, expect, it, vi } from 'vitest';
import { canAccess } from '../access';
import type { PanelConfig } from '../config';
import { customerFailure, customerRequestFromForm } from './customer-form';
import { createCustomersApi } from './customers-api';

const CONFIG = { coreApiUrl: 'http://core.test' } as unknown as PanelConfig;
const CUSTOMER_ID = '0193a5c0-0000-7000-8000-000000002001';
const KEY = '0193a5c0-0000-7000-8000-00000000a001';

function fakeCore(body: unknown = {}, status = 200) {
  return vi.fn(async () => new Response(JSON.stringify(body), { status }));
}

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) {
    data.set(name, value);
  }
  return data;
}

describe('createCustomersApi', () => {
  it('searches with the words, the page and the inactive flag', async () => {
    const fetcher = fakeCore({ items: [], page: 1, size: 50, total: 0 });
    await createCustomersApi(CONFIG, 'token', fetcher as unknown as typeof fetch).search(' juan ', true, 1);

    const [url] = fetcher.mock.calls[0] as unknown as [URL];
    expect(url.pathname).toBe('/customers');
    expect(Object.fromEntries(url.searchParams)).toEqual({ page: '1', size: '50', q: 'juan', inactive: 'true' });
  });

  it('creates with the idempotency key in its header and the privacy acceptance in the body', async () => {
    const fetcher = fakeCore({ id: CUSTOMER_ID }, 201);
    const api = createCustomersApi(CONFIG, 'token', fetcher as unknown as typeof fetch);
    await api.create(KEY, { name: 'Juan', phone: null, email: null, fiscal: null, notes: null, privacyAccepted: true });

    const [url, init] = fetcher.mock.calls[0] as unknown as [URL, RequestInit];
    expect(url.pathname).toBe('/customers');
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>)['Idempotency-Key']).toBe(KEY);
    expect(JSON.parse(init.body as string)).toMatchObject({ name: 'Juan', privacyAccepted: true });
  });

  it('erases with the revision it read and reads the history by page', async () => {
    const fetcher = fakeCore();
    const api = createCustomersApi(CONFIG, 'token', fetcher as unknown as typeof fetch);
    await api.erase(CUSTOMER_ID, 3);
    await api.history(CUSTOMER_ID, 2);

    const [eraseUrl, eraseInit] = fetcher.mock.calls[0] as unknown as [URL, RequestInit];
    expect(eraseUrl.pathname).toBe(`/customers/${CUSTOMER_ID}/erase`);
    expect(JSON.parse(eraseInit.body as string)).toEqual({ expectedRevision: 3 });
    const [historyUrl] = fetcher.mock.calls[1] as unknown as [URL];
    expect(historyUrl.pathname).toBe(`/customers/${CUSTOMER_ID}/history`);
    expect(historyUrl.searchParams.get('page')).toBe('2');
  });
});

describe('customer form', () => {
  it('sends no fiscal data unless the box is ticked, and blanks become null', () => {
    const request = customerRequestFromForm(form({ name: ' Juan ', phone: '', email: '', rfc: 'XAXX010101000' }));
    expect(request).toEqual({ name: 'Juan', phone: null, email: null, notes: null, fiscal: null });
  });

  it('reads the fiscal data in capitals when the box is ticked', () => {
    const request = customerRequestFromForm(
      form({ name: 'Ferretería', withFiscal: 'on', rfc: 'fer010101ab1', legalName: 'FERRETERIA', taxRegime: '601', postalCode: '01000', cfdiUse: 'g03' }),
    );
    expect(request.fiscal).toEqual({ rfc: 'FER010101AB1', legalName: 'FERRETERIA', taxRegime: '601', postalCode: '01000', cfdiUse: 'G03' });
  });

  it('puts each refusal of the core next to its field', () => {
    const state = customerFailure({
      ok: false,
      status: 400,
      detail: null,
      problem: { errors: [{ field: 'fiscal.rfc', code: 'invalid_format' }, { field: 'privacyAccepted', code: 'required' }] },
    });
    expect(state.errors['fiscal.rfc']).toBe('El RFC: no tiene el formato correcto.');
    expect(state.errors.privacyAccepted).toBe('El aviso de privacidad: falta.');
  });

  it('says that someone else changed the customer when the revision is stale', () => {
    expect(customerFailure({ ok: false, status: 409, detail: null, problem: {} }).message).toContain('Recarga');
    expect(customerFailure({ ok: false, status: 410, detail: null, problem: {} }).message).toContain('borrado');
  });
});

describe('customer routes', () => {
  it('let the owner and the manager in, and not the cashier', () => {
    expect(canAccess('/customers', 'owner')).toBe(true);
    expect(canAccess('/customers/new', 'manager')).toBe(true);
    expect(canAccess(`/customers/${CUSTOMER_ID}`, 'cashier')).toBe(false);
  });
});
