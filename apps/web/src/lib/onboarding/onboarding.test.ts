import { describe, expect, it, vi } from 'vitest';
import { limitText, planLimitMessage, readSetupForm, usageText } from './onboarding';
import { createOnboardingApi } from './onboarding-api';
import type { PanelConfig } from '../config';

function form(entries: [string, string][]): FormData {
  const data = new FormData();
  entries.forEach(([name, value]) => data.append(name, value));
  return data;
}

describe('planLimitMessage', () => {
  it('says what the plan allows and that sales go on', () => {
    const message = planLimitMessage(402, { code: 'plan_limit_reached', resource: 'registers', limit: 1, used: 1, plan: 'free' });
    expect(message).toBe('Tu plan Gratis permite 1 caja. Cambia de plan para agregar más. Las ventas siguen igual.');
  });

  it('is null for any other answer', () => {
    expect(planLimitMessage(409, { code: 'code_taken' })).toBeNull();
  });

  it('still says something when the body is unexpected', () => {
    expect(planLimitMessage(402, {})).toContain('ya no permite agregar más');
  });
});

describe('usageText and limitText', () => {
  it('say the count against the limit, and when it is exceeded', () => {
    expect(usageText('registers', { used: 2, limit: 1, exceeded: true })).toBe('2 de 1 caja (excedido)');
    expect(usageText('products', { used: 1340, limit: null, exceeded: false })).toBe('1,340 productos, sin límite');
    expect(limitText('branches', 5)).toBe('5 sucursales');
    expect(limitText('users', null)).toBe('Sin límite');
  });
});

describe('readSetupForm', () => {
  it('sends only the type when the owner keeps the modules of the type and leaves the header empty', () => {
    expect(readSetupForm(form([['businessType', 'ice_cream'], ['modules', 'accounting']]))).toEqual({
      request: { businessType: 'ice_cream' },
    });
  });

  it('sends the chosen modules in a fixed order and the header', () => {
    expect(
      readSetupForm(form([['businessType', 'hardware'], ['customModules', 'on'], ['modules', 'repairs'], ['modules', 'recipes'],
        ['modules', 'teleport'], ['ticketHeader', ' Ferretería Torres ']])),
    ).toEqual({ request: { businessType: 'hardware', modules: ['recipes', 'repairs'], ticketHeader: 'Ferretería Torres' } });
  });

  it('refuses a missing type and a header too long', () => {
    expect(readSetupForm(form([]))).toEqual({ problem: 'Elige el giro de tu negocio.' });
    expect(readSetupForm(form([['businessType', 'other'], ['ticketHeader', 'x'.repeat(401)]]))).toEqual({
      problem: expect.stringContaining('400'),
    });
  });
});

describe('createOnboardingApi', () => {
  it('reads and runs the wizard and reads the plan with the token of the session', async () => {
    const fetcher = vi.fn(async () => new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } }));
    const api = createOnboardingApi({ coreApiUrl: new URL('http://core') } as PanelConfig, 'token-1', fetcher);

    await api.setup();
    await api.applySetup({ businessType: 'other' });
    await api.plan();

    const calls = fetcher.mock.calls as unknown as [URL | string, RequestInit][];
    expect(calls.map(([url, init]) => `${init.method ?? 'GET'} ${new URL(String(url)).pathname}`)).toEqual([
      'GET /setup',
      'PUT /setup',
      'GET /plan',
    ]);
    expect(new Headers(calls[0]![1].headers).get('Authorization')).toBe('Bearer token-1');
    expect(calls[1]![1].body).toBe('{"businessType":"other"}');
  });
});
