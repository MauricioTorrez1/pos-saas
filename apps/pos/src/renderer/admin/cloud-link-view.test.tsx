import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { CloudApi, CloudLinkStatus } from '../../shared/cloud-link';
import { CloudLinkView } from './CloudLinkView';

afterEach(cleanup);

const OFFLINE: CloudLinkStatus = {
  source: 'none',
  connected: false,
  canStoreCredential: true,
  coreUrl: null,
  registerCode: null,
  connectedAt: null,
  lastSyncAt: null,
  lastError: null,
  pending: 42,
};

const CONNECTED: CloudLinkStatus = {
  ...OFFLINE,
  source: 'enrolled',
  connected: true,
  coreUrl: 'https://core.example.com',
  registerCode: 'C1',
  connectedAt: '2026-12-19T18:00:00.000Z',
};

function apiWith(status: CloudLinkStatus, overrides: Partial<CloudApi> = {}): CloudApi {
  return {
    cloudStatus: vi.fn(() => Promise.resolve(status)),
    connectCloud: vi.fn(() => Promise.resolve({ status: 'connected' as const, cloud: CONNECTED })),
    disconnectCloud: vi.fn(() => Promise.resolve(OFFLINE)),
    ...overrides,
  };
}

describe('CloudLinkView', () => {
  it('connects with a scanned QR, which fills the address and presses Enter', async () => {
    const api = apiWith(OFFLINE);
    render(<CloudLinkView cloudApi={api} onBack={() => undefined} />);
    expect(await screen.findByText('Sin conexión')).toBeTruthy();
    expect(screen.getByText('42')).toBeTruthy();

    const field = screen.getByLabelText('QR o clave');
    fireEvent.change(field, { target: { value: 'https://core.example.com#K7M4-Q2XP' } });
    expect(screen.getByLabelText<HTMLInputElement>('Dirección del núcleo').value).toBe('https://core.example.com');
    fireEvent.keyDown(field, { key: 'Enter' });

    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('Caja conectada'));
    expect(api.connectCloud).toHaveBeenCalledWith({ input: 'https://core.example.com#K7M4-Q2XP', coreUrl: 'https://core.example.com' });
    expect(screen.getByText('Conectada')).toBeTruthy();
    expect(screen.getByText('C1')).toBeTruthy();
  });

  it('connects with a typed key and the address, with F2', async () => {
    const api = apiWith(OFFLINE);
    render(<CloudLinkView cloudApi={api} onBack={() => undefined} />);
    await screen.findByText('Sin conexión');

    fireEvent.change(screen.getByLabelText('QR o clave'), { target: { value: 'k7m4q2xp' } });
    fireEvent.change(screen.getByLabelText('Dirección del núcleo'), { target: { value: 'https://core.example.com' } });
    fireEvent.keyDown(window, { key: 'F2' });

    await waitFor(() => expect(api.connectCloud).toHaveBeenCalledWith({ input: 'k7m4q2xp', coreUrl: 'https://core.example.com' }));
  });

  it('says what to do when there is no key, without asking the core', async () => {
    const api = apiWith(OFFLINE);
    render(<CloudLinkView cloudApi={api} onBack={() => undefined} />);
    await screen.findByText('Sin conexión');

    fireEvent.change(screen.getByLabelText('QR o clave'), { target: { value: '7501234567890' } });
    fireEvent.keyDown(window, { key: 'F2' });

    expect((await screen.findByRole('alert')).textContent).toContain('clave de 8 caracteres');
    expect(api.connectCloud).not.toHaveBeenCalled();
  });

  it.each([
    [{ status: 'rejected' as const }, 'ya se usó o caducó'],
    [{ status: 'too_many_attempts' as const, retryAfterSeconds: 900 }, 'Espera 15 minutos'],
    [{ status: 'invalid_core_url' as const }, 'https://'],
  ])('explains a refusal of the core (%j)', async (result, text) => {
    const api = apiWith(OFFLINE, { connectCloud: vi.fn(() => Promise.resolve(result)) });
    render(<CloudLinkView cloudApi={api} onBack={() => undefined} />);
    await screen.findByText('Sin conexión');

    fireEvent.change(screen.getByLabelText('QR o clave'), { target: { value: 'K7M4-Q2XP' } });
    fireEvent.keyDown(window, { key: 'F2' });

    expect((await screen.findByRole('alert')).textContent).toContain(text);
  });

  it('asks before disconnecting, and then says the sales stay saved', async () => {
    const api = apiWith(CONNECTED);
    render(<CloudLinkView cloudApi={api} onBack={() => undefined} />);
    await screen.findByText('Conectada');
    expect(screen.queryByLabelText('QR o clave')).toBeNull();

    fireEvent.keyDown(window, { key: 'F4' });
    expect(screen.getByRole('alert').textContent).toContain('¿Desconectar esta caja?');
    expect(api.disconnectCloud).not.toHaveBeenCalled();
    fireEvent.keyDown(window, { key: 'F4' });

    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('Sigue vendiendo igual'));
    expect(api.disconnectCloud).toHaveBeenCalledOnce();
    expect(screen.getByText('Sin conexión')).toBeTruthy();
  });

  it('only shows the status when the connection comes from the variables', async () => {
    render(<CloudLinkView cloudApi={apiWith({ ...CONNECTED, source: 'environment', registerCode: null })} onBack={() => undefined} />);

    expect(await screen.findByText(/POS_SYNC_URL/)).toBeTruthy();
    expect(screen.queryByLabelText('QR o clave')).toBeNull();
    expect(screen.queryByText(/Desconectar/)).toBeNull();
  });

  it('tells the owner in words when the core no longer knows the register', async () => {
    render(<CloudLinkView cloudApi={apiWith({ ...CONNECTED, lastError: 'The core answered 401' })} onBack={() => undefined} />);

    expect(await screen.findByText(/ya no reconoce esta caja/)).toBeTruthy();
  });

  it('goes back with Esc', async () => {
    const onBack = vi.fn();
    render(<CloudLinkView cloudApi={apiWith(OFFLINE)} onBack={onBack} />);
    await screen.findByText('Sin conexión');

    fireEvent.keyDown(window, { key: 'Escape' });

    expect(onBack).toHaveBeenCalledOnce();
  });
});
