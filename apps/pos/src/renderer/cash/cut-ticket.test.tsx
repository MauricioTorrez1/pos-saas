import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import type { UserSummary } from '../../shared/auth';
import type { CashCut, CashStatus } from '../../shared/cash-api';
import { DEFAULT_CUT_TICKET_SETTINGS, type CutTicketApi, type CutTicketSettings } from '../../shared/cut-ticket';
import type { PosApi } from '../../shared/pos-api';
import { CashDialog } from './CashDialog';
import { CutTicketSettingsTab } from './CutTicketSettingsTab';

const OWNER: UserSummary = { id: 'owner-1', name: 'Mauricio', role: 'owner' };

const LINE = { expectedCents: 10_000, countedCents: 10_000, differenceCents: 0 };
const CUT: CashCut = { id: 'cut-1', cutAt: '2026-12-08T02:00:00.000Z', cutBy: 'Mauricio', reason: null, cash: LINE, card: LINE, transfer: LINE, isBalanced: true };

const OPEN_CASH: CashStatus = {
  session: { id: 'session-1', openedBy: 'Mauricio', openedAt: '2026-12-07T14:00:00.000Z', openingFloatCents: 50_000 },
  totals: null,
  expected: null,
  withdrawalLimitCents: 500_000,
  shouldWithdraw: false,
};

function fakeCutTicketApi(settings: CutTicketSettings = DEFAULT_CUT_TICKET_SETTINGS): CutTicketApi & { [key: string]: ReturnType<typeof vi.fn> } {
  return {
    getSettings: vi.fn(() => Promise.resolve(settings)),
    saveSettings: vi.fn(() => Promise.resolve()),
    listCuts: vi.fn(() =>
      Promise.resolve([
        { cutId: 'cut-2', folio: 'C-000002', cutAt: '2026-12-08T02:00:00.000Z', cutBy: 'Ana', businessDay: '2026-12-07', isSupplementary: true, cashDifferenceCents: -40, revision: null, canRevise: true },
        { cutId: 'cut-1', folio: 'C-000001', cutAt: '2026-12-07T02:00:00.000Z', cutBy: 'Mauricio', businessDay: '2026-12-06', isSupplementary: false, cashDifferenceCents: 0, revision: null, canRevise: true },
      ]),
    ),
    preview: vi.fn((cutId: string) => Promise.resolve({ lines: ['   CORTE DE CAJA', `Corte ${cutId}`], columns: 32, isFull: true, showsProfit: false })),
    print: vi.fn(() => Promise.resolve({ status: 'printed' as const })),
    savePdf: vi.fn(() => Promise.resolve({ status: 'saved' as const, path: 'C:\\corte.pdf' })),
    detail: vi.fn(() => Promise.resolve(null)),
    revise: vi.fn(() => Promise.resolve({ status: 'not_found' as const })),
  };
}

function fakePosApi(): PosApi {
  return {
    getCashStatus: () => Promise.resolve({ ...OPEN_CASH, expected: { cashCents: 10_000, cardCents: 10_000, transferCents: 10_000 } }),
    closeCashSession: () => Promise.resolve({ status: 'closed', cut: CUT }),
  } as unknown as PosApi;
}

async function makeTheCut(cutTicketApi: CutTicketApi): Promise<void> {
  render(<CashDialog posApi={fakePosApi()} user={OWNER} status={OPEN_CASH} onStatusChange={() => undefined} onClose={() => undefined} mode="exit_cut" cutTicketApi={cutTicketApi} />);
  fireEvent.change(screen.getByLabelText('Billetes de $100'), { target: { value: '1' } });
  fireEvent.change(screen.getByLabelText('Total de vouchers de tarjeta'), { target: { value: '100' } });
  fireEvent.change(screen.getByLabelText('Total de transferencias recibidas'), { target: { value: '100' } });
  fireEvent.keyDown(window, { key: 'F2' });
  await screen.findByText('¿El conteo es correcto?');
  fireEvent.keyDown(window, { key: 'F2' });
  await screen.findByText('Caja cerrada');
}

beforeAll(() => {
  // jsdom has no modal dialogs.
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.setAttribute('open', '');
  };
});

afterEach(cleanup);

describe('the cut ticket after the cut', () => {
  it('prints at once when the owner chose to print always', async () => {
    const api = fakeCutTicketApi({ ...DEFAULT_CUT_TICKET_SETTINGS, printPolicy: 'always' });
    await makeTheCut(api);
    await waitFor(() => expect(api.print).toHaveBeenCalledWith('cut-1'));
    expect(await screen.findByText('Ticket del corte impreso.')).toBeTruthy();
  });

  it('asks first when the owner chose to ask, and prints with F2', async () => {
    const api = fakeCutTicketApi();
    await makeTheCut(api);
    expect(await screen.findByText('¿Imprimir el ticket del corte? Oprime F2.')).toBeTruthy();
    expect(api.print).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.keyDown(window, { key: 'F2' });
    });
    await waitFor(() => expect(api.print).toHaveBeenCalledTimes(1));
  });

  it('does not print or ask when the owner chose never, and still shows the ticket with F4', async () => {
    const api = fakeCutTicketApi({ ...DEFAULT_CUT_TICKET_SETTINGS, printPolicy: 'never' });
    await makeTheCut(api);
    await waitFor(() => expect(api.getSettings).toHaveBeenCalled());
    expect(screen.queryByText('¿Imprimir el ticket del corte? Oprime F2.')).toBeNull();
    fireEvent.keyDown(window, { key: 'F4' });
    const preview = await screen.findByLabelText('Vista previa del ticket del corte');
    expect(preview.textContent).toContain('Corte cut-1');
    expect(api.print).not.toHaveBeenCalled();
  });

  it('saves the ticket as a PDF with F8', async () => {
    const api = fakeCutTicketApi({ ...DEFAULT_CUT_TICKET_SETTINGS, printPolicy: 'never' });
    await makeTheCut(api);
    fireEvent.keyDown(window, { key: 'F8' });
    expect(await screen.findByText('Ticket del corte guardado en C:\\corte.pdf')).toBeTruthy();
  });
});

describe('the past cuts', () => {
  it('lists the cuts with F9 and prints again the one chosen with the arrows', async () => {
    const api = fakeCutTicketApi({ ...DEFAULT_CUT_TICKET_SETTINGS, printPolicy: 'always' });
    render(<CashDialog posApi={fakePosApi()} user={OWNER} status={OPEN_CASH} onStatusChange={() => undefined} onClose={() => undefined} cutTicketApi={api} />);
    fireEvent.keyDown(window, { key: 'F9' });
    expect(await screen.findByText('Cortes anteriores', { selector: 'h2' })).toBeTruthy();
    expect(screen.getByText(/C-000002/u).textContent).toContain('(suplementario)');
    expect(screen.getByText('Faltan $0.40')).toBeTruthy();
    fireEvent.keyDown(window, { key: 'ArrowDown' });
    await act(async () => {
      fireEvent.keyDown(window, { key: 'F2' });
    });
    await waitFor(() => expect(api.print).toHaveBeenCalledWith('cut-1'));
    // The list only offers: it never prints by itself, whatever the setting.
    expect(api.print).toHaveBeenCalledTimes(1);
  });
});

describe('CutTicketSettingsTab', () => {
  it('saves when, how long, and whether a cashier sees the profit', async () => {
    const api = fakeCutTicketApi();
    render(<CutTicketSettingsTab cutTicketApi={api} />);
    fireEvent.change(await screen.findByLabelText('Al hacer el corte'), { target: { value: 'always' } });
    fireEvent.change(screen.getByLabelText('Versión del ticket'), { target: { value: 'short' } });
    fireEvent.click(screen.getByLabelText('Mostrar costo y utilidad cuando el corte lo hace un cajero'));
    fireEvent.click(screen.getByText('Guardar ticket del corte'));
    await waitFor(() => expect(api.saveSettings).toHaveBeenCalledWith({ printPolicy: 'always', version: 'short', cashierSeesProfit: true }));
    expect(await screen.findByText('Guardado. El siguiente corte ya imprime así.')).toBeTruthy();
  });
});
