// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PortalTicket } from '@/lib/self-invoice/portal-api';
import { SelfInvoicePortal, type PortalActions } from './self-invoice-portal';

afterEach(cleanup);

const TICKET: PortalTicket = {
  businessName: 'Tlapalería Torres',
  folio: 87,
  day: '2026-12-05',
  totalCents: 11600,
  lastDay: '2026-12-31',
  state: 'AVAILABLE',
};

function actions(overrides: Partial<PortalActions> = {}): PortalActions {
  return {
    requestChallenge: vi.fn(async () => ({ ok: true as const, value: { challenge: 'c', bits: 0 } })),
    findTicket: vi.fn(async () => ({ ok: true as const, value: TICKET })),
    invoiceTicket: vi.fn(async () => ({
      ok: true as const,
      value: { fiscalUuid: 'uuid-1', folio: 87, totalCents: 11600, emailSent: false, downloadToken: 'a.b.c.d' },
    })),
    ...overrides,
  };
}

const solve = async () => '0';

async function findTheTicket(): Promise<void> {
  fireEvent.change(screen.getByLabelText('Total del ticket'), { target: { value: '116' } });
  fireEvent.click(screen.getByRole('button', { name: 'Buscar ticket' }));
  await screen.findByText('Tlapalería Torres');
}

function fillValidData(): void {
  fireEvent.change(screen.getByLabelText('RFC'), { target: { value: 'ABC010203AB1' } });
  fireEvent.change(screen.getByLabelText('Nombre o razón social'), { target: { value: 'ACME' } });
  fireEvent.change(screen.getByLabelText('Régimen fiscal'), { target: { value: '601' } });
  fireEvent.change(screen.getByLabelText('Código postal fiscal'), { target: { value: '64000' } });
}

describe('SelfInvoicePortal', () => {
  it('fills the code from the QR, finds the ticket and invoices it with the accepted notice', async () => {
    const fake = actions();
    render(<SelfInvoicePortal actions={fake} initialCode="PF2XDSZR14D2" solve={solve} />);
    await findTheTicket();
    expect(fake.findTicket).toHaveBeenCalledWith('PF2XDSZR14D2', '116', { challenge: 'c', solution: '0' });

    fillValidData();
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Facturar' }));

    await screen.findByText(/quedó timbrada/u);
    expect(fake.invoiceTicket).toHaveBeenCalledWith(
      'PF2XDSZR14D2',
      '116',
      expect.objectContaining({ taxId: 'ABC010203AB1' }),
      true,
      '',
      { challenge: 'c', solution: '0' },
    );
    expect(screen.getByRole('link', { name: 'Descargar PDF' }).getAttribute('href')).toBe('/factura/archivo?tipo=pdf&enlace=a.b.c.d');
  });

  it('marks an invalid RFC and sends nothing', async () => {
    const fake = actions();
    render(<SelfInvoicePortal actions={fake} initialCode="PF2XDSZR14D2" solve={solve} />);
    await findTheTicket();
    fillValidData();
    fireEvent.change(screen.getByLabelText('RFC'), { target: { value: 'ABC0102' } });
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Facturar' }));

    await screen.findByText(/El RFC no es válido/u);
    expect(screen.getByLabelText('RFC').getAttribute('aria-invalid')).toBe('true');
    expect(fake.invoiceTicket).not.toHaveBeenCalled();
  });

  it('explains why a ticket in a global invoice is not invoiced here and offers no form', async () => {
    render(
      <SelfInvoicePortal
        actions={actions({ findTicket: vi.fn(async () => ({ ok: true as const, value: { ...TICKET, state: 'IN_GLOBAL' as const } })) })}
        initialCode="PF2XDSZR14D2"
        solve={solve}
      />,
    );
    await findTheTicket();
    expect(screen.getByRole('alert').textContent).toMatch(/factura global/u);
    expect(screen.queryByRole('form', { name: 'Datos fiscales' })).toBeNull();
  });

  it('shows the message of a refusal of the core', async () => {
    render(
      <SelfInvoicePortal
        actions={actions({
          findTicket: vi.fn(async () => ({ ok: false as const, problem: { code: 'ticket_not_found', fieldErrors: [], providerMessage: null } })),
        })}
        solve={solve}
      />,
    );
    fireEvent.change(screen.getByLabelText('Código del ticket'), { target: { value: 'ZZZZZZZZZZZZ' } });
    fireEvent.change(screen.getByLabelText('Total del ticket'), { target: { value: '1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Buscar ticket' }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/No encontramos un ticket/u));
  });
});
