import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import type { UserSummary } from '../../shared/auth';
import type { CashCut, CashStatus, CloseCashRequest } from '../../shared/cash-api';
import type { CutDetail } from '../../shared/cut-revision';
import { DEFAULT_CUT_TICKET_SETTINGS, type CutSummary, type CutTicketApi } from '../../shared/cut-ticket';
import type { PosApi } from '../../shared/pos-api';
import { CashDialog } from './CashDialog';

const OWNER: UserSummary = { id: 'owner-1', name: 'Mauricio', role: 'owner' };
const CASHIER: UserSummary = { id: 'cashier-1', name: 'Ana', role: 'cashier' };
const EXPECTED = { cashCents: 61_600, cardCents: 10_000, transferCents: 0 };

const OPEN_CASH: CashStatus = {
  session: { id: 'session-1', openedBy: 'Mauricio', openedAt: '2026-12-16T14:00:00.000Z', openingFloatCents: 50_000 },
  totals: null,
  expected: EXPECTED,
  withdrawalLimitCents: 500_000,
  shouldWithdraw: false,
};

const LINE = { expectedCents: 0, countedCents: 0, differenceCents: 0 };
const CUT: CashCut = { id: 'cut-1', cutAt: '2026-12-16T22:00:00.000Z', cutBy: 'Mauricio', reason: null, cash: LINE, card: LINE, transfer: LINE, isBalanced: true };

const SUMMARY: CutSummary = {
  cutId: 'cut-1',
  folio: 'C-000001',
  cutAt: '2026-12-16T22:00:00.000Z',
  cutBy: 'Ana',
  businessDay: '2026-12-16',
  isSupplementary: false,
  cashDifferenceCents: -1600,
  revision: null,
  canRevise: true,
};

const DETAIL: CutDetail = {
  cutId: 'cut-1',
  businessDay: '2026-12-16',
  expected: EXPECTED,
  counted: { cashCents: 60_000, cardCents: 10_000, transferCents: 0 },
  versions: [{ id: 'cut-1', kind: 'original', at: '2026-12-16T22:00:00.000Z', by: 'Ana', authorizedBy: null, counted: { cashCents: 60_000, cardCents: 10_000, transferCents: 0 }, reason: 'Faltan 16' }],
  canRevise: true,
};

const REVISED: CutDetail = {
  ...DETAIL,
  counted: EXPECTED,
  versions: [...DETAIL.versions, { id: 'rev-1', kind: 'correction', at: '2026-12-16T23:00:00.000Z', by: 'Mauricio', authorizedBy: 'Mauricio', counted: EXPECTED, reason: 'Un billete bajo la charola' }],
};

function fakePosApi(close = vi.fn((_request: CloseCashRequest) => Promise.resolve({ status: 'closed' as const, cut: CUT }))): PosApi & { closeCashSession: typeof close } {
  return { getCashStatus: () => Promise.resolve(OPEN_CASH), closeCashSession: close } as unknown as PosApi & { closeCashSession: typeof close };
}

function fakeCutTicketApi(summary: CutSummary = SUMMARY): CutTicketApi & { revise: ReturnType<typeof vi.fn> } {
  return {
    getSettings: () => Promise.resolve({ ...DEFAULT_CUT_TICKET_SETTINGS, printPolicy: 'never' }),
    saveSettings: () => Promise.resolve(),
    listCuts: () => Promise.resolve([summary]),
    preview: () => Promise.resolve(null),
    print: () => Promise.resolve({ status: 'printed' }),
    savePdf: () => Promise.resolve({ status: 'cancelled' }),
    detail: () => Promise.resolve(DETAIL),
    revise: vi.fn(() => Promise.resolve({ status: 'revised' as const, detail: REVISED })),
  };
}

function type(label: string, value: string): void {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

async function press(key: string): Promise<void> {
  await act(async () => {
    fireEvent.keyDown(window, { key });
  });
}

beforeAll(() => {
  // jsdom has no modal dialogs.
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.setAttribute('open', '');
  };
});

afterEach(cleanup);

describe('«¿El conteo es correcto?» before the cut (E1-78)', () => {
  it('checks a balanced count against what is expected, and closes only with «Sí, cerrar»', async () => {
    const posApi = fakePosApi();
    render(<CashDialog posApi={posApi} user={CASHIER} status={OPEN_CASH} onStatusChange={() => undefined} onClose={() => undefined} mode="exit_cut" />);
    type('Billetes de $500', '1');
    type('Billetes de $100', '1');
    type('Monedas de $10', '1');
    type('Monedas de $5', '1');
    type('Monedas de $1', '1');
    type('Total de vouchers de tarjeta', '100');
    type('Total de transferencias recibidas', '0');
    await press('F2');

    expect(await screen.findByText('¿El conteo es correcto?')).toBeTruthy();
    expect(screen.getByRole('status', { name: 'Revisión del conteo' }).textContent).toContain('cuadra');
    expect(posApi.closeCashSession).not.toHaveBeenCalled();
    await press('F2');

    await screen.findByText('Caja cerrada');
    expect(posApi.closeCashSession).toHaveBeenCalledWith({ counts: { 50000: 1, 10000: 1, 1000: 1, 500: 1, 100: 1 }, cardCountedCents: 10_000, transferCountedCents: 0, reason: '' });
  });

  it('warns in red when it does not balance, and «Volver a contar» brings back what was typed', async () => {
    const posApi = fakePosApi();
    render(<CashDialog posApi={posApi} user={CASHIER} status={OPEN_CASH} onStatusChange={() => undefined} onClose={() => undefined} mode="exit_cut" />);
    type('Billetes de $500', '1');
    type('Billetes de $100', '1');
    type('Total de vouchers de tarjeta', '100');
    await press('F2');

    const alert = await screen.findByRole('alert', { name: 'Revisión del conteo' });
    expect(alert.textContent).toContain('faltan $16.00 en efectivo');
    expect(alert.textContent).toContain('Vuelve a contar');
    await press('F2');
    expect(await screen.findByText('No cuadra. Vuelve a contar o escribe el motivo de la diferencia.')).toBeTruthy();
    expect(posApi.closeCashSession).not.toHaveBeenCalled();

    await press('Escape');
    expect((screen.getByLabelText('Billetes de $500') as HTMLInputElement).value).toBe('1');
    type('Monedas de $10', '1');
    type('Monedas de $5', '1');
    type('Monedas de $1', '1');
    await press('F2');
    expect((await screen.findByRole('status', { name: 'Revisión del conteo' })).textContent).toContain('cuadra');
  });

  it('closes with a difference once its reason is written', async () => {
    const posApi = fakePosApi();
    render(<CashDialog posApi={posApi} user={CASHIER} status={OPEN_CASH} onStatusChange={() => undefined} onClose={() => undefined} mode="exit_cut" />);
    type('Billetes de $500', '1');
    type('Billetes de $100', '1');
    type('Total de vouchers de tarjeta', '100');
    await press('F2');
    await screen.findByRole('alert', { name: 'Revisión del conteo' });
    type('Motivo de la diferencia', 'Se dio mal un cambio');
    await press('F2');

    await screen.findByText('Caja cerrada');
    expect(posApi.closeCashSession.mock.calls[0]![0].reason).toBe('Se dio mal un cambio');
  });
});

describe('correcting a past cut (E1-78)', () => {
  async function openHistory(user: UserSummary, api: CutTicketApi): Promise<void> {
    render(<CashDialog posApi={fakePosApi()} user={user} status={OPEN_CASH} onStatusChange={() => undefined} onClose={() => undefined} cutTicketApi={api} />);
    await press('F9');
    await screen.findByText('Corregir corte');
  }

  it('lets the owner correct the totals with a reason, and shows every version after', async () => {
    const api = fakeCutTicketApi();
    await openHistory(OWNER, api);
    await press('F6');

    expect(await screen.findByText('Corregir el corte C-000001')).toBeTruthy();
    expect((screen.getByLabelText('Efectivo contado') as HTMLInputElement).value).toBe('600.00');
    expect(screen.queryByLabelText('PIN del dueño')).toBeNull();
    type('Efectivo contado', '616');
    await press('F2');
    expect(await screen.findByText('Escribe el motivo de la corrección.')).toBeTruthy();
    type('Motivo de la corrección', 'Un billete bajo la charola');
    await press('F2');

    await waitFor(() =>
      expect(api.revise).toHaveBeenCalledWith({ cutId: 'cut-1', kind: 'correction', cashCountedCents: 61_600, cardCountedCents: 10_000, transferCountedCents: 0, reason: 'Un billete bajo la charola' }),
    );
    expect(await screen.findByText('Corte C-000001 corregido.')).toBeTruthy();
    const versions = await screen.findByRole('region', { name: 'Versiones del corte' });
    expect(versions.textContent).toContain('Corregido en la versión 2');
    expect(versions.textContent).toContain('Vigente');
  });

  it('asks a cashier for the PIN of the owner to void a cut and count it again', async () => {
    const api = fakeCutTicketApi();
    await openHistory(CASHIER, api);
    await press('F7');

    expect(await screen.findByText('Anular y rehacer el corte C-000001')).toBeTruthy();
    type('Billetes de $500', '1');
    type('Billetes de $100', '1');
    type('Monedas de $10', '1');
    type('Monedas de $5', '1');
    type('Monedas de $1', '1');
    type('Total de vouchers de tarjeta', '100');
    await press('F2');
    expect(await screen.findByText('¿El conteo es correcto?')).toBeTruthy();
    type('Motivo de la anulación', 'Se contó mal');
    type('PIN del dueño', '4321');
    await press('F2');

    await waitFor(() =>
      expect(api.revise).toHaveBeenCalledWith({
        cutId: 'cut-1',
        kind: 'redo',
        counts: { 50000: 1, 10000: 1, 1000: 1, 500: 1, 100: 1 },
        cardCountedCents: 10_000,
        transferCountedCents: 0,
        reason: 'Se contó mal',
        ownerPin: '4321',
      }),
    );
    expect(await screen.findByText('Corte C-000001 anulado y rehecho.')).toBeTruthy();
  });

  it('says why when the PIN is wrong, and keeps the form', async () => {
    const api = fakeCutTicketApi();
    api.revise.mockResolvedValueOnce({ status: 'wrong_pin', attemptsLeft: 2 });
    await openHistory(CASHIER, api);
    await press('F6');
    await screen.findByText('Corregir el corte C-000001');
    type('Efectivo contado', '616');
    type('Motivo de la corrección', 'Un billete');
    type('PIN del dueño', '0000');
    await press('F2');

    expect(await screen.findByText('PIN del dueño incorrecto. Quedan 2 intentos.')).toBeTruthy();
    expect(screen.getByText('Corregir el corte C-000001')).toBeTruthy();
  });

  it('offers no change for a cut of more than 7 days, only its ticket', async () => {
    const api = fakeCutTicketApi({ ...SUMMARY, canRevise: false, revision: 'correction' });
    render(<CashDialog posApi={fakePosApi()} user={OWNER} status={OPEN_CASH} onStatusChange={() => undefined} onClose={() => undefined} cutTicketApi={api} />);
    await press('F9');

    expect(await screen.findByText(/más de 7 días/u)).toBeTruthy();
    expect(screen.getByText('Corregido')).toBeTruthy();
    expect(screen.queryByText('Corregir corte')).toBeNull();
    await press('F6');
    expect(screen.queryByText('Corregir el corte C-000001')).toBeNull();
  });
});
