// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createInvoicingApi } from '@/lib/invoicing/invoicing-api';
import { cfdiFailureMessage, settingsFailureMessage } from '@/lib/invoicing/messages';
import { EMPTY_SETTINGS_STATE, type SettingsActionState } from '@/lib/invoicing/types';
import type { PanelConfig } from '@/lib/config';
import { InvoicingSettingsForm } from './invoicing-settings-form';

afterEach(cleanup);

type Action = (previous: SettingsActionState, data: FormData) => Promise<SettingsActionState>;

function failed(problem: Record<string, unknown>, status = 422) {
  return { ok: false as const, status, detail: null, problem };
}

describe('InvoicingSettingsForm', () => {
  it('lets the owner pick an option and shows what was saved', async () => {
    const action = vi.fn<Action>().mockResolvedValue({ saved: 'allow', error: null });
    render(<InvoicingSettingsForm policy="store_only" mayChange action={action} />);

    expect((screen.getByRole('radio', { name: /Solo en la tienda/ }) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByRole('radio', { name: /También en el portal/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Guardar ajuste' }));

    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('Guardado: También en el portal.'));
    const sent = action.mock.calls[0]![1];
    expect(sent.get('saleInGlobalPolicy')).toBe('allow');
  });

  it('shows the error of the core', async () => {
    const action = vi.fn<Action>().mockResolvedValue({ ...EMPTY_SETTINGS_STATE, error: 'Solo el dueño cambia los ajustes de facturación.' });
    render(<InvoicingSettingsForm policy="refuse" mayChange action={action} />);

    fireEvent.click(screen.getByRole('button', { name: 'Guardar ajuste' }));

    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('Solo el dueño'));
  });

  it('shows a manager the option in force without a form', () => {
    render(<InvoicingSettingsForm policy="refuse" mayChange={false} action={vi.fn<Action>()} />);

    expect(screen.queryByRole('radio')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByText(/No facturarla aparte/)).toBeTruthy();
  });
});

describe('invoicing settings messages and client', () => {
  it('explains a refusal of the settings and of a sale in a global', () => {
    expect(settingsFailureMessage(failed({}, 403))).toContain('Solo el dueño');
    expect(settingsFailureMessage(failed({ code: 'invalid_setting' }))).toContain('tres opciones');
    expect(cfdiFailureMessage(failed({ code: 'sale_in_global' }))).toContain('global timbrada');
  });

  it('reads and changes the settings at the core', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () =>
      new Response(JSON.stringify({ saleInGlobalPolicy: 'refuse' }), { status: 200, headers: { 'Content-Type': 'application/json' } }),
    );
    const api = createInvoicingApi({ coreApiUrl: 'http://core.test' } as unknown as PanelConfig, 'token', fetcher);

    expect(await api.getSettings()).toMatchObject({ ok: true, data: { saleInGlobalPolicy: 'refuse' } });
    await api.changeSettings({ saleInGlobalPolicy: 'refuse' });

    const [url, init] = fetcher.mock.calls[1]!;
    expect(String(url)).toBe('http://core.test/invoices/settings');
    expect(init?.method).toBe('PUT');
    expect(init?.body).toBe('{"saleInGlobalPolicy":"refuse"}');
  });
});
