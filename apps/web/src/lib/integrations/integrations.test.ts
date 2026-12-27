import { describe, expect, it, vi } from 'vitest';
import { createIntegrationsApi } from './integrations-api';
import { deliveryOutcome, eventLabel, integrationFailureOf, integrationFailureText, readKeyForm, readWebhookForm } from './integrations';
import type { PanelConfig } from '../config';

function form(fields: Record<string, string | string[]>): FormData {
  const data = new FormData();
  Object.entries(fields).forEach(([name, value]) => (Array.isArray(value) ? value : [value]).forEach((item) => data.append(name, item)));
  return data;
}

describe('the integrations screens', () => {
  it('reads a new API key with only the scopes the core knows', () => {
    expect(readKeyForm(form({ name: ' Tienda en línea ', scope: ['catalog:read', 'sales:read', 'admin'] }))).toEqual({
      name: 'Tienda en línea',
      scopes: ['catalog:read', 'sales:read'],
    });
    expect(readKeyForm(form({ name: 'Sin permisos' }))).toBeNull();
    expect(readKeyForm(form({ name: '  ', scope: 'stock:read' }))).toBeNull();
    expect(readKeyForm(form({ name: 'x'.repeat(81), scope: 'stock:read' }))).toBeNull();
  });

  it('reads a webhook only with https, no password in the address and at least one event', () => {
    expect(readWebhookForm(form({ url: ' https://example.com/hooks ', description: '', event: ['sale.completed', 'nope'] }))).toEqual({
      url: 'https://example.com/hooks',
      description: null,
      events: ['sale.completed'],
    });
    expect(readWebhookForm(form({ url: 'http://example.com/hooks', event: 'sale.completed' }))).toBeNull();
    expect(readWebhookForm(form({ url: 'https://user:pass@example.com/', event: 'sale.completed' }))).toBeNull();
    expect(readWebhookForm(form({ url: 'https://example.com/' }))).toBeNull();
    expect(readWebhookForm(form({ url: 'no es una dirección', event: 'sale.completed' }))).toBeNull();
  });

  it('says what failed and how each delivery went', () => {
    expect(integrationFailureOf(403)).toBe('forbidden');
    expect(integrationFailureOf(422)).toBe('invalid');
    expect(integrationFailureOf(409)).toBe('id_taken');
    expect(integrationFailureOf(503)).toBe('unavailable');
    expect(integrationFailureText('<script>')).toBe(integrationFailureText('unknown'));
    expect(eventLabel('webhook.test')).toBe('Evento de prueba');
    expect(eventLabel('sale.completed')).toBe('Venta cobrada');
    expect(deliveryOutcome({ status: 'succeeded', lastStatusCode: 204, lastError: null, attempts: 1 })).toBe('Entregado (204)');
    expect(deliveryOutcome({ status: 'pending', lastStatusCode: 500, lastError: 'http_500', attempts: 2 })).toBe('Reintentará: el servidor respondió 500');
    expect(deliveryOutcome({ status: 'failed', lastStatusCode: null, lastError: 'blocked_address', attempts: 1 })).toBe(
      'Falló: la dirección apunta a una red privada',
    );
    expect(deliveryOutcome({ status: 'pending', lastStatusCode: null, lastError: null, attempts: 0 })).toBe('En espera');
  });

  it('calls the core with the session token and never puts a secret in the path', async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ key: {}, secret: 'posk_x', replayed: false }), { status: 201 }));
    const api = createIntegrationsApi({ coreApiUrl: 'https://core.example' } as unknown as PanelConfig, 'token', fetcher as unknown as typeof fetch);
    const result = await api.createKey('0190a0b0-0000-7000-8000-000000000001', 'Tienda', ['catalog:read']);
    expect(result.ok).toBe(true);
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(String(url)).toBe('https://core.example/api-keys');
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual({ id: '0190a0b0-0000-7000-8000-000000000001', name: 'Tienda', scopes: ['catalog:read'] });
  });
});
