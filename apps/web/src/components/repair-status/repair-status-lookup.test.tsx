// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RepairStatus } from '@/lib/repair-status/repair-status';
import { RepairStatusLookup, type RepairStatusActions } from './repair-status-lookup';

afterEach(cleanup);

const READY: RepairStatus = {
  folio: 'TLAP-RC1-00001',
  status: 'ready',
  receivedAt: '2026-12-20T16:00:00Z',
  updatedAt: '2026-12-23T18:30:00Z',
  history: [
    { status: 'diagnosing', changedAt: '2026-12-21T15:00:00Z' },
    { status: 'ready', changedAt: '2026-12-23T18:30:00Z' },
  ],
  warrantyUntil: null,
};

function actions(overrides: Partial<RepairStatusActions> = {}): RepairStatusActions {
  return {
    requestChallenge: vi.fn(async () => ({ ok: true as const, value: { challenge: 'c', bits: 0 } })),
    findStatus: vi.fn(async () => ({ ok: true as const, value: READY })),
    ...overrides,
  };
}

const solve = async () => '0';

function search(folio: string, phone: string): void {
  fireEvent.change(screen.getByLabelText('Folio de la reparación'), { target: { value: folio } });
  fireEvent.change(screen.getByLabelText('Tu teléfono'), { target: { value: phone } });
  fireEvent.click(screen.getByRole('button', { name: 'Consultar' }));
}

describe('RepairStatusLookup', () => {
  it('solves the challenge, sends the folio and the phone, and shows the state with the date of each step', async () => {
    const fake = actions();
    render(<RepairStatusLookup actions={fake} solve={solve} />);

    search('tlap-rc1-00001', '55 1234 5678');

    expect(await screen.findByRole('heading', { name: 'Listo para recoger' })).toBeTruthy();
    expect(screen.getByText(/Pasa a recogerlo con tu comprobante/u)).toBeTruthy();
    expect(screen.getByText(/En diagnóstico · 21 de diciembre de 2026/u)).toBeTruthy();
    expect(screen.getByText(/Recibido · 20 de diciembre de 2026/u)).toBeTruthy();
    expect(fake.findStatus).toHaveBeenCalledWith('tlap-rc1-00001', '55 1234 5678', '', { challenge: 'c', solution: '0' });
  });

  it('shows the warranty of a delivered repair', async () => {
    const delivered = { ...READY, status: 'delivered' as const, warrantyUntil: '2027-01-22' };
    render(<RepairStatusLookup actions={actions({ findStatus: vi.fn(async () => ({ ok: true as const, value: delivered })) })} solve={solve} />);

    search('TLAP-RC1-00001', '5512345678');

    expect(await screen.findByText('Garantía hasta el 22 de enero de 2027.')).toBeTruthy();
  });

  it('gives one message for a wrong folio or phone, without saying which', async () => {
    const notFound = vi.fn(async () => ({
      ok: false as const,
      problem: { code: 'repair_not_found', fieldErrors: [], providerMessage: null },
    }));
    render(<RepairStatusLookup actions={actions({ findStatus: notFound })} solve={solve} />);

    search('TLAP-RC1-00009', '5512345678');

    expect((await screen.findByRole('alert')).textContent).toMatch(/No encontramos una reparación con ese folio y ese teléfono/u);
    expect(screen.queryByLabelText('Estado de tu reparación')).toBeNull();
  });

  it('stops when the challenge is refused, and starts with the folio of a link', async () => {
    const findStatus = vi.fn();
    const limited = vi.fn(async () => ({
      ok: false as const,
      problem: { code: 'rate_limited', fieldErrors: [], providerMessage: null },
    }));
    render(<RepairStatusLookup actions={actions({ requestChallenge: limited, findStatus })} initialFolio="TLAP-RC1-00001" solve={solve} />);

    expect((screen.getByLabelText('Folio de la reparación') as HTMLInputElement).value).toBe('TLAP-RC1-00001');
    fireEvent.change(screen.getByLabelText('Tu teléfono'), { target: { value: '5512345678' } });
    fireEvent.click(screen.getByRole('button', { name: 'Consultar' }));

    expect((await screen.findByRole('alert')).textContent).toMatch(/demasiadas consultas/u);
    expect(findStatus).not.toHaveBeenCalled();
  });
});
